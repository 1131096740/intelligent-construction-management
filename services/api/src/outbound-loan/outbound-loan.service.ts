import {
  canReadDraftRecord,
  draftOwnerOnlyWhere,
  filterVisibleDraftRecords
} from "../common/draft-visibility";
import {
  CLEARED_SIX_STATE_RETURN_FIELDS,
  canSixStateReviewTransition,
  initialSixStateReviewStatus,
  sixStateReviewStateAfterAction
} from "../common/six-state-review-lifecycle";
import {
  chinaDateOnly,
  evaluateOutboundLoanOverdue,
  parseOutboundLoanCounterpartyKey,
  type OutboundLoanFundingChannel,
  type OutboundLoanRollingLedger,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException
} from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { activeScopedApprovalDelegatorIds } from "../approval/active-approval-delegations";
import {
  resolveApprovalReviewIdentity,
  type FrozenApprovalNode
} from "../approval/approval-review-identity";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerFields,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import {
  snapshotApprovalSignature,
  withApprovalIdentity
} from "../approval/approval-signature-snapshot";
import {
  activeApprovalNodeIndexes,
  isParallelApprovalRound,
  isSerialApprovalRound
} from "../approval/parallel-approval-protocol";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawApprovalInstanceBeforeFirstApproval
} from "../approval/approval-withdrawal-guard";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { PrismaService } from "../database/prisma.service";
import {
  runReadOnlyTransaction,
  withSerializableRetry
} from "../database/serializable-transaction";
import { FileService } from "../file/file.service";
import {
  uploadMultipartPrivateFile,
  type DiskOrMemoryUploadedFile
} from "../file/uploaded-file";
import { BankFeeService } from "../fund-account/bank-fee.service";
import { FundReceiptReviewNotificationService } from "../fund-account/fund-receipt-review-notification.service";
import { planAccountSourceAllocations } from "../fund-account/fund-source-auto-allocation.helper";
import {
  assertAttachedBankFeeAccountEligible,
  mapBankFeeAllocationsAcrossBatchLineage,
  parseOptionalAttachedBankFeeCents
} from "../fund-account/bank-fee-validation";
import { nextDailySequentialCode } from "../fund-account/fund-account-code";
import { currentFundCompanyRoles } from "../fund-account/fund-account-duty";
import {
  assertFundVoucherFileBindable,
  resolvePublicCashCustodianFlag
} from "../fund-account/fund-receipt-opening-policy";
import type {
  AvailableBalanceSnapshot,
  ConfirmedRegistrationSnapshot,
  LineageBatchEdge
} from "../fund-account/fund-source-batch-occupancy";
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
  availableRegisteredBalance,
  RegisteredBalanceDecimal
} from "../payment/registered-payment-funding";
import {
  OUTBOUND_LOAN_APPLY_GLOBAL_ROLES,
  OUTBOUND_LOAN_APPROVAL_FLOW_TYPE,
  OUTBOUND_LOAN_BACKFILL_WRITE_ROLES,
  OUTBOUND_LOAN_BUSINESS_TYPE,
  OUTBOUND_LOAN_CHANNEL_LABELS,
  OUTBOUND_LOAN_DEDUCT_TREATMENT_LABELS,
  OUTBOUND_LOAN_DISBURSE_ROLES,
  OUTBOUND_LOAN_LEDGER_READ_ROLES,
  OUTBOUND_LOAN_REVERSE_ROLES,
  OUTBOUND_LOAN_REVIEW_ACTION,
  OUTBOUND_LOAN_STATUS_LABELS,
  allowedOutboundLoanBackfillOptionsForAccount,
  allowedOutboundLoanExternalChannel,
  assertOutboundLoanReversalAuthority,
  canActorReverseOutboundLoanRecord,
  evaluatePostOpeningOutboundLoanDeductReversal,
  normalizeBorrowerSelectionInput,
  normalizeOptionalExpectedRepayOn,
  normalizeOutboundLoanSourceAllocations,
  normalizePositiveOutboundLoanAmountYuan,
  outboundLoanApprovalDuties,
  resolveOutboundLoanBackfillConfirmGovernance,
  resolveOutboundLoanBackfillCreateGovernance,
  validateDisbursementDateAndTreatment,
  validateOutboundLoanBackfillChannelAndDatePolicy,
  type NormalizedOutboundLoanAllocationLine
} from "./outbound-loan-policy";
import {
  acquireContributorLock,
  acquireContributorLocksInOrder,
  loadAllOutboundLoanRollingData,
  loadBorrowerAutocompleteSuggestions,
  lockFundAccountsInOrder,
  resolveBorrowerIdentity
} from "./outbound-loan-rolling-ledger";
import type {
  AbandonOutboundLoanDraftDto,
  ActOutboundLoanDto,
  AttachOutboundLoanEvidenceDto,
  BorrowerSummariesQueryDto,
  CancelOutboundLoanBackfillDto,
  ConfirmOutboundLoanBackfillDto,
  CreateOutboundLoanBackfillDto,
  CreateOutboundLoanDto,
  DisburseOutboundLoanDto,
  ListOutboundLoansQueryDto,
  OutboundLoanDeductOpeningTreatment,
  OutboundLoanStatus,
  ResubmitOutboundLoanBackfillDto,
  ResubmitOutboundLoanDto,
  ReturnOutboundLoanBackfillDto,
  ReverseOutboundLoanBackfillDto,
  ReverseOutboundLoanDisbursementDto,
  SaveOutboundLoanBackfillDraftDto,
  SaveOutboundLoanDraftDto,
  UploadDisbursementVoucherDto,
  WithdrawOutboundLoanBackfillDto
} from "./outbound-loan.dto";

type Tx = Prisma.TransactionClient;

const LOAN_DETAIL_INCLUDE = {
  borrowerBusinessParty: { select: { id: true, name: true } },
  borrowerUser: { select: { id: true, name: true, phone: true } },
  project: { select: { id: true, name: true, isActive: true } },
  account: {
    select: {
      id: true,
      scopeKey: true,
      kind: true,
      companyEntityId: true,
      company: { select: { id: true, name: true, isActive: true } },
      publicCashCustody: { select: { currentCustodianId: true } }
    }
  },
  companyEntity: { select: { id: true, name: true } },
  evidenceFile: {
    select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
  },
  approvalInstance: {
    select: {
      id: true,
      status: true,
      flowType: true,
      businessType: true,
      businessId: true,
      currentNodeIndex: true,
      frozenNodes: true,
      applicantUserId: true
    }
  },
  registration: {
    select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
  },
  reversalRegistration: {
    select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
  },
  createdBy: { select: { id: true, name: true } },
  confirmedBy: { select: { id: true, name: true } },
  returnedBy: { select: { id: true, name: true } },
  cancelledBy: { select: { id: true, name: true } },
  reversedBy: { select: { id: true, name: true } },
  backfillAllocations: {
    include: {
      sourceBatch: {
        select: {
          id: true,
          lineNo: true,
          sourceStatus: true,
          sourceName: true,
          projectStatus: true,
          projectId: true,
          amountYuan: true
        }
      }
    },
    orderBy: { id: "asc" as const }
  },
  disbursements: {
    include: {
      account: {
        select: {
          id: true,
          scopeKey: true,
          kind: true,
          companyEntityId: true,
          company: { select: { id: true, name: true } },
          publicCashCustody: { select: { currentCustodianId: true } }
        }
      },
      companyEntity: { select: { id: true, name: true } },
      voucherFile: {
        select: { id: true, originalName: true, mimeType: true, sizeBytes: true }
      },
      registration: {
        select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
      },
      reversalRegistration: {
        select: { id: true, version: true, kind: true, balanceYuan: true, asOfDate: true }
      },
      executedBy: { select: { id: true, name: true } },
      reversedBy: { select: { id: true, name: true } },
      sourceAllocations: {
        include: {
          sourceBatch: {
            select: {
              id: true,
              lineNo: true,
              sourceStatus: true,
              sourceName: true,
              projectStatus: true,
              projectId: true,
              amountYuan: true
            }
          }
        },
        orderBy: { id: "asc" as const }
      }
    },
    orderBy: [{ paidOn: "asc" as const }, { createdAt: "asc" as const }]
  }
} satisfies Prisma.OutboundLoanInclude;

type OutboundLoanWithDetail = Prisma.OutboundLoanGetPayload<{
  include: typeof LOAN_DETAIL_INCLUDE;
}>;

type RegistrationWithSources = Prisma.FundAccountBalanceRegistrationGetPayload<{
  include: { sources: true };
}>;

interface AccountReversalContext {
  currentConfirmed: ConfirmedRegistrationSnapshot | null;
  available: AvailableBalanceSnapshot | null;
  pendingReview: boolean;
  maxConfirmedCorrectionVersion: number | null;
  lineageBatches: LineageBatchEdge[];
  isCustodian: boolean;
}

function sha256Hex(payload: unknown): string {
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function requiredTrimmedText(value: string | undefined | null, message: string): string {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed) throw new BadRequestException(message);
  return trimmed;
}

function optionalTrimmedText(value: string | undefined | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export async function resolveOutboundLoanReviewIdentity(
  tx: Tx,
  actorId: string,
  projectId: string | null,
  roundId: string,
  nodeIndex: number,
  node: FrozenApprovalNode,
  directHolderOnly = false
) {
  const actorRow = await tx.user.findUnique({
    where: { id: actorId },
    select: { isActive: true }
  });
  if (!actorRow?.isActive) return null;

  const resolver = new CompanyRoleResolverService(tx as never);
  const loadScope = async (userId: string) => {
    const globalRoleKeys = await currentFundCompanyRoles(tx, userId);
    const projectRoleSet = new Set<RoleKey>();
    if (projectId) {
      try {
        const fromPositions = await resolver.resolveActiveRoleScopesInTransaction(
          tx,
          userId,
          projectId
        );
        for (const r of fromPositions) projectRoleSet.add(r);
      } catch {
        // user may only be assigned via ProjectMember
      }
      if (typeof tx.projectMember?.findMany === "function") {
        const members = await tx.projectMember.findMany({
          where: { userId, projectId },
          select: { positionKey: true }
        });
        for (const m of members) {
          if (m.positionKey) projectRoleSet.add(m.positionKey as RoleKey);
        }
      }
    }
    return {
      globalRoleKeys,
      projectRoleKeys: [...projectRoleSet]
    };
  };

  const actorRoleScopes = await loadScope(actorId);
  const eligibleRoles = (scopes: { globalRoleKeys: RoleKey[]; projectRoleKeys: RoleKey[] }) => [
    ...new Set([
      ...scopes.globalRoleKeys.filter((role) => role !== "project_manager"),
      ...scopes.projectRoleKeys.filter((role) => role === "project_manager")
    ])
  ];
  const roles = eligibleRoles(actorRoleScopes);
  if (roles.length === 1 && roles[0] === "super_admin") return null;

  const delegatorIds = directHolderOnly
    ? []
    : await activeScopedApprovalDelegatorIds(tx, actorId, {
        actionKey: OUTBOUND_LOAN_REVIEW_ACTION,
        resourceType: OUTBOUND_LOAN_BUSINESS_TYPE,
        resourceId: `${roundId}:${nodeIndex}`
      });
  const activeDelegators = await Promise.all(
    delegatorIds.map(async (userId) => {
      const roleScopes = await loadScope(userId);
      return { userId, roleKeys: eligibleRoles(roleScopes), roleScopes };
    })
  );

  const identity = resolveApprovalReviewIdentity({
    node,
    actorUserId: actorId,
    actorRoleKeys: roles,
    actorRoleScopes,
    activeDelegators
  });
  return identity ? { identity, roles } : null;
}

@Injectable()
export class OutboundLoanService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: AuthService,
    private readonly audit: AuditService,
    @Optional() private readonly files?: FileService,
    @Optional() private readonly bankFees?: BankFeeService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {}

  // ===========================================================================
  // Options, List, Borrower Summaries & Detail
  // ===========================================================================

  async options(actorId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const [roles, managedProjectIds] = await Promise.all([
        this.activeRoles(tx, actorId),
        this.managedProjectIds(tx, actorId)
      ]);
      const canApplyGlobal = roles.some((role) => OUTBOUND_LOAN_APPLY_GLOBAL_ROLES.includes(role));
      const canApplyProjectOnly = !canApplyGlobal && managedProjectIds.length > 0;
      const canApplyApproval = canApplyGlobal || canApplyProjectOnly;
      const canCreateBackfill = roles.some((role) =>
        OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role)
      );
      const canDisburse = roles.some((role) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(role));
      const canReadGlobalLedger = roles.some((role) =>
        OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role)
      );

      if (!canApplyApproval && !canCreateBackfill && !canDisburse) {
        throw new ForbiddenException("当前账号无权发起对外出借或办理出借补录/放款");
      }

      const [
        projects,
        constructionEnterprises,
        employees,
        existingBorrowers,
        persistedAccounts
      ] = await Promise.all([
        tx.project.findMany({
          where: {
            isActive: true,
            ...(canApplyProjectOnly && !canCreateBackfill && !canDisburse
              ? { id: { in: managedProjectIds } }
              : {})
          },
          select: { id: true, name: true, code: true },
          orderBy: { name: "asc" }
        }),
        tx.businessParty.findMany({
          where: { type: "organization", status: "active" },
          select: { id: true, name: true },
          orderBy: { name: "asc" }
        }),
        tx.user.findMany({
          where: { isActive: true },
          select: { id: true, name: true, phone: true },
          orderBy: { name: "asc" }
        }),
        canReadGlobalLedger ? loadBorrowerAutocompleteSuggestions(tx) : Promise.resolve([]),
        canCreateBackfill || canDisburse
          ? tx.registeredFundAccount.findMany({
              include: {
                company: { select: { id: true, name: true, isActive: true } },
                publicCashCustody: { select: { currentCustodianId: true } },
                registrations: {
                  orderBy: { version: "desc" },
                  take: 10,
                  include: { sources: { orderBy: { lineNo: "asc" } } }
                }
              }
            })
          : Promise.resolve([])
      ]);

      const companyCapability = resolveCompanyExecutionCapability(roles);
      const accounts = [];
      for (const account of persistedAccounts) {
        if (account.kind === "company" && !account.company?.isActive) continue;
        const latestConfirmed =
          account.registrations.find((row) => row.status === "confirmed") ?? null;
        if (!latestConfirmed) continue;
        const hasPendingCorrection = account.registrations.some(
          (row) => row.status === "pending_review" && row.kind === "correction"
        );
        const accountKind = account.kind as "public_cash" | "company";
        const isCustodian =
          accountKind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        const backfillGovernance = allowedOutboundLoanBackfillOptionsForAccount({
          accountKind,
          roles,
          isCustodian,
          currentBalanceKnown: latestConfirmed.balanceYuan !== null,
          hasPendingCorrection
        });
        const canDisburseThisAccount =
          accountKind === "public_cash" ? isCustodian : companyCapability.canExecute;

        const available =
          latestConfirmed.balanceYuan !== null
            ? await availableRegisteredBalance(tx, latestConfirmed)
            : null;
        const pendingBatchIds = new Set(
          (available?.pendingAllocations ?? []).flatMap((p) => p.candidateSourceIds)
        );
        const hasAmbiguousHold = Boolean(
          available?.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
        );

        accounts.push({
          accountId: account.id,
          scopeKey: account.scopeKey,
          kind: accountKind,
          name:
            accountKind === "public_cash"
              ? "公共现金"
              : (account.company?.name ?? account.scopeKey),
          companyEntityId: account.companyEntityId,
          currentRegistrationId: latestConfirmed.id,
          asOfDate: latestConfirmed.asOfDate,
          balanceYuan:
            available?.balanceYuan?.toFixed(4) ??
            latestConfirmed.balanceYuan?.toFixed(4) ??
            null,
          hasPendingCorrection,
          hasAmbiguousHold,
          isCustodian,
          backfillGovernance,
          disbursementGovernance: {
            canDisburse: canDisburseThisAccount,
            executionMode:
              accountKind === "public_cash"
                ? isCustodian
                  ? "public_cash_custodian"
                  : null
                : companyCapability.executionMode,
            requiresDirectorProxyReason:
              accountKind === "company" && companyCapability.requiresDirectorProxyReason,
            supportsAttachedBankFee:
              accountKind === "company" &&
              canDisburseThisAccount &&
              latestConfirmed.balanceYuan !== null &&
              !hasPendingCorrection
          },
          sources: (available?.sources ?? []).map((source) => ({
            id: source.id,
            lineNo: source.lineNo,
            sourceStatus: source.sourceStatus,
            sourceName: source.sourceName,
            projectStatus: source.projectStatus,
            projectId: source.projectId,
            amountYuan: source.amountYuan.toFixed(4),
            isPendingAllocated: pendingBatchIds.has(source.id)
          }))
        });
      }

      accounts.sort((a, b) =>
        a.kind === "public_cash"
          ? -1
          : b.kind === "public_cash"
            ? 1
            : a.name.localeCompare(b.name, "zh")
      );

      return {
        canApplyApproval,
        canApplyCompanyLevel: canApplyGlobal,
        canCreateBackfill,
        canDisburse,
        projects,
        constructionEnterprises,
        employees,
        existingBorrowers,
        accounts,
        externalChannel: allowedOutboundLoanExternalChannel(roles)
      };
    });
  }

  async list(actorId: string, query: ListOutboundLoansQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const [roles, managedProjectIds] = await Promise.all([
        this.activeRoles(tx, actorId),
        this.managedProjectIds(tx, actorId)
      ]);
      const isGlobalReader = roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role));
      const isApplicantOrPmRole =
        roles.includes("comprehensive_staff") || managedProjectIds.length > 0;
      const delegatedLoanIds = isGlobalReader
        ? []
        : await this.delegatedApprovalLoanIds(tx, actorId);

      if (!isGlobalReader && !isApplicantOrPmRole && !delegatedLoanIds.length) {
        throw new ForbiddenException("当前账号无权查看对外出借台账");
      }

      const includeReversed = query.includeReversed !== "false";
      const statusFilter: Prisma.OutboundLoanWhereInput = query.status
        ? query.status === "reversed" && !includeReversed
          ? { status: { in: [] } }
          : { status: query.status }
        : includeReversed
          ? {}
          : { status: { not: "reversed" } };

      const keyword = query.keyword?.trim();
      const whereConditions: Prisma.OutboundLoanWhereInput[] = [];
      if (!isGlobalReader) {
        whereConditions.push({
          entryMode: "approval",
          OR: [
            { createdByUserId: actorId },
            ...(managedProjectIds.length ? [{ projectId: { in: managedProjectIds } }] : []),
            ...(delegatedLoanIds.length ? [{ id: { in: delegatedLoanIds } }] : [])
          ]
        });
      }
      if (Object.keys(statusFilter).length > 0) {
        whereConditions.push(statusFilter);
      }
      if (query.entryMode) {
        whereConditions.push({ entryMode: query.entryMode });
      }
      if (query.counterpartyKey?.trim()) {
        whereConditions.push({ counterpartyKey: query.counterpartyKey.trim() });
      }
      if (query.projectId?.trim()) {
        whereConditions.push({ projectId: query.projectId.trim() });
      }
      if (keyword) {
        whereConditions.push({
          OR: [
            { code: { contains: keyword, mode: "insensitive" } },
            { borrowerNameSnapshot: { contains: keyword, mode: "insensitive" } },
            { reason: { contains: keyword, mode: "insensitive" } },
            { projectNameSnapshot: { contains: keyword, mode: "insensitive" } }
          ]
        });
      }

      whereConditions.push(
        draftOwnerOnlyWhere(actorId, { ownerFields: ["createdByUserId"] }) as Prisma.OutboundLoanWhereInput
      );
      const where: Prisma.OutboundLoanWhereInput =
        whereConditions.length > 0 ? { AND: whereConditions } : {};

      const rawRows = await tx.outboundLoan.findMany({
        where,
        include: LOAN_DETAIL_INCLUDE,
        orderBy: [{ createdAt: "desc" }]
      });
      const rows = filterVisibleDraftRecords(rawRows, {
        actorUserId: actorId,
        getStatus: (row) => row.status,
        getOwnerUserIds: (row) => [row.createdByUserId]
      });

      const accountIds = [
        ...new Set(
          rows.flatMap((row) => [
            ...(row.accountId ? [row.accountId] : []),
            ...row.disbursements.map((d) => d.accountId)
          ])
        )
      ];
      const pendingApprovalIds = rows
        .filter((row) => row.status === "approval_pending")
        .map((row) => row.id);
      const projectIdByLoanId = new Map(rows.map((row) => [row.id, row.projectId]));
      const [contextsByAccountId, rollingData, attachedBankFees, activeApprovals, nonApprovalHandlers] = await Promise.all([
        this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
        this.loadRollingDataIfAuthorized(tx, roles),
        this.loadAttachedBankFeesByLoanRows(tx, rows),
        loadActiveApprovalSummaries(tx, OUTBOUND_LOAN_BUSINESS_TYPE, pendingApprovalIds, {
          projectIdByBusinessId: projectIdByLoanId,
          prioritizeUserId: actorId
        }),
        resolveRoleHolderNamesBatch(
          tx,
          rows.flatMap<RoleHolderLookupRequest>((row) => {
            if (row.status === "approved_pending_disbursement" || row.status === "partially_disbursed") {
              return [{
                key: row.id,
                roleKeys: ["finance_staff", "finance_director"],
                scope: "global"
              }];
            }
            if (row.status === "pending_review") {
              return [{
                key: row.id,
                roleKeys: ["finance_director"],
                scope: "global"
              }];
            }
            return [];
          })
        )
      ]);

      const formatted = await Promise.all(
        rows.map(async (row) => {
          const view = await this.formatLoanView(
            tx,
            row,
            actorId,
            roles,
            contextsByAccountId,
            rollingData,
            attachedBankFees
          );
          const activeApproval = activeApprovals.get(row.id);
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
          } else if (row.status === "approved_pending_disbursement" || row.status === "partially_disbursed") {
            const holders = nonApprovalHandlers.get(row.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? "any" : "single",
              currentHandlerSubtitle: row.status === "partially_disbursed" ? "待出纳继续放款" : "待出纳放款"
            };
          } else if (row.status === "pending_review") {
            const holders = nonApprovalHandlers.get(row.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? "any" : "single",
              currentHandlerSubtitle: "待财务主管复核"
            };
          } else if (row.status === "draft") {
            handlerFields = {
              currentHandlerNames: [],
              currentHandlerMode: "single",
              currentHandlerSubtitle: "草稿待修改提交"
            };
          } else if (row.status === "rejected" || row.status === "returned") {
            handlerFields = {
              currentHandlerNames: [],
              currentHandlerMode: "single",
              currentHandlerSubtitle: "已驳回待修改"
            };
          }
          return { ...view, ...handlerFields };
        })
      );

      const items =
        query.overdueOnly === "true"
          ? formatted.filter((item) => item.overdue.isOverdue)
          : formatted;

      return {
        items,
        readOnly:
          !roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role)) &&
          !roles.some((role) => OUTBOUND_LOAN_APPLY_GLOBAL_ROLES.includes(role)) &&
          managedProjectIds.length === 0
      };
    });
  }

  async borrowerSummaries(actorId: string, query: BorrowerSummariesQueryDto) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
        throw new ForbiddenException("当前账号无权查看借款总台账借款人汇总");
      }

      const rollingData = await loadAllOutboundLoanRollingData(tx);
      const today = chinaDateOnly(new Date());
      const keyword = query.keyword?.trim().toLowerCase() ?? "";

      const borrowers = [];
      let totalPrincipal = new RegisteredBalanceDecimal(0);
      let totalConfirmedRepayment = new RegisteredBalanceDecimal(0);
      let totalNetRemaining = new RegisteredBalanceDecimal(0);
      let totalExcessReceived = new RegisteredBalanceDecimal(0);
      let totalOverdueOriginCount = 0;
      let totalOverdueAmount = new RegisteredBalanceDecimal(0);

      for (const [counterpartyKey, ledger] of rollingData.ledgersByCounterpartyKey.entries()) {
        const meta = rollingData.metaByCounterpartyKey.get(counterpartyKey);
        const parsed = parseOutboundLoanCounterpartyKey(counterpartyKey);
        const borrowerName =
          meta?.borrowerName ??
          (parsed.borrowerKind === "person" || parsed.borrowerKind === "other"
            ? parsed.value
            : counterpartyKey);

        if (keyword && !borrowerName.toLowerCase().includes(keyword)) {
          continue;
        }

        let overdueOriginCount = 0;
        let maxOverdueDays = 0;
        let overdueAmount = new RegisteredBalanceDecimal(0);
        const originsWithOverdue = ledger.origins.map((origin) => {
          const overdue = evaluateOutboundLoanOverdue({
            expectedRepayOn: origin.expectedRepayOn,
            remainingPrincipalYuan: origin.remainingPrincipalYuan,
            asOf: today
          });
          if (overdue.isOverdue) {
            overdueOriginCount += 1;
            if (overdue.overdueDays > maxOverdueDays) maxOverdueDays = overdue.overdueDays;
            overdueAmount = overdueAmount.plus(origin.remainingPrincipalYuan);
          }
          return { ...origin, overdue };
        });

        const isOverdue = overdueOriginCount > 0;
        const netRemainingDecimal = new RegisteredBalanceDecimal(
          ledger.summary.netRemainingPrincipalYuan
        );
        if (query.overdueOnly === "true" && !isOverdue) continue;
        if (query.onlyOutstanding === "true" && netRemainingDecimal.lte(0)) continue;

        totalPrincipal = totalPrincipal.plus(ledger.summary.totalPrincipalYuan);
        totalConfirmedRepayment = totalConfirmedRepayment.plus(
          ledger.summary.totalConfirmedRepaymentYuan
        );
        totalNetRemaining = totalNetRemaining.plus(ledger.summary.netRemainingPrincipalYuan);
        totalExcessReceived = totalExcessReceived.plus(ledger.summary.excessReceivedYuan);
        totalOverdueOriginCount += overdueOriginCount;
        totalOverdueAmount = totalOverdueAmount.plus(overdueAmount);

        borrowers.push({
          ...ledger.summary,
          borrowerKind: meta?.borrowerKind ?? parsed.borrowerKind,
          borrowerName,
          borrowerBusinessPartyId: meta?.borrowerBusinessPartyId ?? null,
          borrowerUserId: meta?.borrowerUserId ?? null,
          isOverdue,
          overdueOriginCount,
          maxOverdueDays,
          overdueAmountYuan: overdueAmount.toFixed(4),
          origins: originsWithOverdue
        });
      }

      borrowers.sort((a, b) => {
        if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
        return new RegisteredBalanceDecimal(b.netRemainingPrincipalYuan)
          .minus(a.netRemainingPrincipalYuan)
          .toNumber();
      });

      return {
        asOfDate: today,
        totals: {
          borrowerCount: borrowers.length,
          totalPrincipalYuan: totalPrincipal.toFixed(4),
          totalConfirmedRepaymentYuan: totalConfirmedRepayment.toFixed(4),
          netRemainingPrincipalYuan: totalNetRemaining.toFixed(4),
          excessReceivedYuan: totalExcessReceived.toFixed(4),
          overdueOriginCount: totalOverdueOriginCount,
          overdueAmountYuan: totalOverdueAmount.toFixed(4)
        },
        items: borrowers
      };
    });
  }

  async detail(actorId: string, loanId: string) {
    const id = loanId?.trim();
    if (!id) throw new BadRequestException("请提供有效的对外出借单据编号");

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const [roles, managedProjectIds] = await Promise.all([
        this.activeRoles(tx, actorId),
        this.managedProjectIds(tx, actorId)
      ]);
      const row = await tx.outboundLoan.findUnique({
        where: { id },
        include: LOAN_DETAIL_INCLUDE
      });
      if (!row) throw new NotFoundException("对外出借单据不存在");

      await this.assertCanReadLoan(tx, row, actorId, roles, managedProjectIds);

      const accountIds = [
        ...new Set([
          ...(row.accountId ? [row.accountId] : []),
          ...row.disbursements.map((d) => d.accountId)
        ])
      ];
      const [contextsByAccountId, rollingData, attachedBankFees] = await Promise.all([
        this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
        this.loadRollingDataIfAuthorized(tx, roles, { filterCounterpartyKey: row.counterpartyKey }),
        this.loadAttachedBankFeesByLoanRows(tx, [row])
      ]);

      return this.formatLoanView(
        tx,
        row,
        actorId,
        roles,
        contextsByAccountId,
        rollingData,
        attachedBankFees
      );
    });
  }

  // ===========================================================================
  // Private File Uploads
  // ===========================================================================

  async uploadEvidenceFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的对外出借借款协议/借条文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const [roles, managedProjectIds] = await Promise.all([
        this.activeRoles(tx, actorId),
        this.managedProjectIds(tx, actorId)
      ]);
      const allowed =
        roles.some((role) => OUTBOUND_LOAN_APPLY_GLOBAL_ROLES.includes(role)) ||
        roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role)) ||
        managedProjectIds.length > 0;
      if (!allowed) {
        throw new ForbiddenException("当前账号无权上传对外出借附件");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  async uploadDisbursementVoucherFile(
    actorId: string,
    file: DiskOrMemoryUploadedFile | undefined,
    idempotencyKey?: string
  ) {
    if (!file) throw new BadRequestException("请选择要上传的对外出借放款回单文件");
    if (!this.files) throw new BadRequestException("文件服务暂不可用，请稍后重试");
    await runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.activeRoles(tx, actorId);
      if (!roles.some((role) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(role))) {
        throw new ForbiddenException("仅出纳、财务主管或综合部主管可上传对外出借放款凭证");
      }
    });

    return uploadMultipartPrivateFile(this.files, file, {
      uploadedByUserId: actorId,
      ...(idempotencyKey ? { idempotencyKey } : {})
    });
  }

  // ===========================================================================
  // Approval-Mode Outbound Loan: Create, Parallel Approval Act, Resubmit, Attach Evidence
  // ===========================================================================

  async createApprovalLoan(actorId: string, input: CreateOutboundLoanDto) {
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少提交幂等凭据");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    const payloadFingerprint = sha256Hex({
      entryMode: "approval",
      borrowerInput,
      projectId,
      amountYuan,
      expectedRepayOn,
      preferredFundingChannel: input.preferredFundingChannel,
      reason,
      interestNote,
      note,
      evidenceFileId
    });

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const replay = await tx.outboundLoan.findUnique({
            where: { idempotencyKey },
            include: LOAN_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一提交凭据不能用于不同的对外出借申请");
            }
            const roles = await this.activeRoles(tx, actorId);
            const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
              filterCounterpartyKey: replay.counterpartyKey
            });
            return this.formatLoanView(
              tx,
              replay,
              actorId,
              roles,
              new Map(),
              rollingData,
              new Map()
            );
          }
          if (onlyReplay) {
            throw new ConflictException("对外出借申请状态未确认，请刷新页面核实");
          }

          const roles = await this.activeRoles(tx, actorId);
          await this.assertCanInitiateApprovalLoan(tx, actorId, roles, projectId);

          let projectNameSnapshot: string | null = null;
          if (projectId) {
            const project = await tx.project.findFirst({
              where: { id: projectId, isActive: true },
              select: { id: true, name: true }
            });
            if (!project) {
              throw new BadRequestException("所选关联项目不存在或已停用");
            }
            projectNameSnapshot = project.name;
          }

          const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

          // Fixed lock order #1: lock counterpartyKey
          await acquireContributorLock(tx, borrower.counterpartyKey);

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "对外出借申请"
            });
          }

          const loanId = randomUUID();
          const approvalInstanceId = randomUUID();
          const code = await nextDailySequentialCode(
            tx.outboundLoan,
            `CJ${chinaDateOnly(new Date()).replaceAll("-", "")}-`,
            3
          );
          const duties = outboundLoanApprovalDuties(projectId);

          await tx.approvalInstance.create({
            data: {
              id: approvalInstanceId,
              flowType: OUTBOUND_LOAN_APPROVAL_FLOW_TYPE,
              businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
              businessId: loanId,
              status: "in_progress",
              currentNodeIndex: 0,
              frozenNodes: duties as unknown as Prisma.InputJsonValue,
              applicantUserId: actorId
            }
          });

          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId,
              actorUserId: actorId,
              action: "submit",
              comment: reason
            }
          });

          await tx.outboundLoan.create({
            data: {
              id: loanId,
              code,
              entryMode: "approval",
              status: "approval_pending",
              revision: 1,
              counterpartyKey: borrower.counterpartyKey,
              borrowerKind: borrower.borrowerKind,
              borrowerNameSnapshot: borrower.borrowerNameSnapshot,
              borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
              borrowerUserId: borrower.borrowerUserId,
              projectId,
              projectNameSnapshot,
              amountYuan,
              disbursedYuan: "0.0000",
              expectedRepayOn,
              preferredFundingChannel: input.preferredFundingChannel,
              reason,
              interestNote,
              note,
              evidenceFileId,
              approvalInstanceId,
              createdByUserId: actorId,
              idempotencyKey,
              payloadFingerprint
            }
          });

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan.approval.submit",
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: loanId,
            metadata: {
              code,
              counterpartyKey: borrower.counterpartyKey,
              borrowerName: borrower.borrowerNameSnapshot,
              projectId,
              amountYuan,
              preferredFundingChannel: input.preferredFundingChannel,
              approvalInstanceId,
              parallelNodeCount: duties.length
            }
          });

          const created = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: loanId },
            include: LOAN_DETAIL_INCLUDE
          });
          const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
            filterCounterpartyKey: created.counterpartyKey
          });
          return this.formatLoanView(
            tx,
            created,
            actorId,
            roles,
            new Map(),
            rollingData,
            new Map()
          );
        },
        { label: "outbound_loan.create_approval", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      throw error;
    }
  }

  async actApproval(actorId: string, loanId: string, input: ActOutboundLoanDto) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const reason =
      input.action === "withdraw"
        ? (input.reason?.trim() || "申请人主动撤回")
        : requiredTrimmedText(input.reason ?? "", "请填写审批意见");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借支持审批或撤回操作");
        }

        // Fixed lock order #1 -> #2: counterparty -> OutboundLoan
        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const row = await tx.outboundLoan.findUniqueOrThrow({
          where: { id },
          include: LOAN_DETAIL_INCLUDE
        });
        if (row.revision !== input.expectedRevision) {
          throw new ConflictException("对外出借单据版本已变化，请刷新后再操作");
        }
        if (row.status !== "approval_pending" || !row.approvalInstanceId) {
          throw new ConflictException("当前对外出借审批轮已结束，请刷新核对");
        }

        if (row.approvalInstanceId && typeof tx.$queryRaw === "function") {
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."ApprovalInstance" WHERE id = ${row.approvalInstanceId} FOR UPDATE`
          );
        }
        const round = await tx.approvalInstance.findUniqueOrThrow({
          where: { id: row.approvalInstanceId }
        });
        if (
          input.expectedApprovalInstanceId !== undefined &&
          input.expectedApprovalInstanceId !== round.id
        ) {
          throw new ConflictException("当前对外出借审批轮次已变化，请刷新页面后重试");
        }
        if (
          input.expectedApprovalUpdatedAt !== undefined &&
          round.updatedAt instanceof Date &&
          round.updatedAt.toISOString() !== input.expectedApprovalUpdatedAt
        ) {
          throw new ConflictException("当前对外出借审批进度已变化，请刷新页面后重试");
        }
        if (
          !["in_progress", "approval_pending"].includes(round.status) ||
          round.businessId !== row.id ||
          round.businessType !== OUTBOUND_LOAN_BUSINESS_TYPE ||
          (!isParallelApprovalRound(round.frozenNodes) && !isSerialApprovalRound(round.frozenNodes))
        ) {
          throw new ConflictException("当前对外出借审批实例已结束或配置异常");
        }

        const parallel = isParallelApprovalRound(round.frozenNodes);
        const nodes = structuredClone(round.frozenNodes) as Array<
          FrozenApprovalNode & { approvedRoleKeys?: RoleKey[] }
        >;
        const now = new Date();
        let nextStatus: OutboundLoanStatus = row.status as OutboundLoanStatus;
        let nextRoundStatus = round.status;
        let nextNodeIndex = round.currentNodeIndex;
        let approvedAt: Date | null = null;
        let rejectedAt: Date | null = null;
        let withdrawnAt: Date | null = null;
        let resolvedNodeIndex: number | null = null;

        if (input.action === "withdraw") {
          if (row.createdByUserId !== actorId) {
            throw new ForbiddenException("仅原申请人可撤回审批中的对外出借申请");
          }
          await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, round);
          nextStatus = "draft";
          nextRoundStatus = "withdrawn";
          withdrawnAt = now;
          await tx.approvalActionLog.create({
            data: {
              approvalInstanceId: round.id,
              actorUserId: actorId,
              action: "withdraw",
              comment: reason
            }
          });
        } else {
          const isReturnToPrevious =
            input.action === "return_to_previous" || input.action === "reject_previous";
          const activeIndexes = activeApprovalNodeIndexes(nodes, round.currentNodeIndex);
          let targetIndex = input.nodeIndex;
          if (targetIndex === undefined) {
            const matchedIndexes: number[] = [];
            for (const idx of activeIndexes) {
              const candidate = await resolveOutboundLoanReviewIdentity(
                tx,
                actorId,
                row.projectId,
                round.id,
                idx,
                nodes[idx]!
              );
              if (candidate) matchedIndexes.push(idx);
            }
            if (matchedIndexes.length === 1) {
              targetIndex = matchedIndexes[0];
            } else if (matchedIndexes.length === 0) {
              throw new ForbiddenException("当前账号无权办理此对外出借审批职责");
            } else {
              throw new BadRequestException("当前账号同时具备多项待审职责，请指定审批节点序号");
            }
          }

          if (!activeIndexes.includes(targetIndex)) {
            throw new ConflictException("该审批职责已办理或不属于当前活跃审批节点");
          }
          if (isReturnToPrevious) {
            if (parallel) {
              throw new BadRequestException("并联审批只能退回原申请人修改");
            }
            if (targetIndex === 0) {
              throw new BadRequestException("当前已经是第一个审批节点，不能退回上一节点");
            }
          }
          resolvedNodeIndex = targetIndex;
          const node = nodes[targetIndex]!;
          const review = await resolveOutboundLoanReviewIdentity(
            tx,
            actorId,
            row.projectId,
            round.id,
            targetIndex,
            node
          );
          if (!review) {
            throw new ForbiddenException("当前账号无权办理此对外出借审批职责");
          }

          const selfReview = await confirmApprovalSelfReview({
            applicantUserId: row.createdByUserId,
            actorUserId: actorId,
            actorRoleKeys: review.roles,
            approvedRoleKey: review.identity.approvedRoleKey,
            representedUserId: review.identity.representedUserId,
            viaAssignment: review.identity.viaAssignment,
            selfReviewReason: reason,
            confirmationPassword: input.confirmationPassword,
            confirmPassword: (password) => this.auth.confirmPassword(actorId, password, tx)
          });

          const signature =
            input.action === "approve"
              ? await snapshotApprovalSignature(tx, actorId, { required: true })
              : null;

          const actionName = isReturnToPrevious ? "return_to_previous" : input.action;
          await tx.approvalActionLog.create({
            data: await withApprovalIdentity(
              tx,
              {
                approvalInstanceId: round.id,
                actorUserId: actorId,
                action: actionName,
                comment: reason,
                representedUserId: review.identity.representedUserId,
                approvedRoleKey: review.identity.approvedRoleKey,
                ...(signature
                  ? {
                      signatureFileIdSnapshot: signature.fileId,
                      signatureSha256Snapshot: signature.sha256,
                      signatureVersionIdSnapshot: signature.versionId
                    }
                  : {}),
                metadata: {
                  nodeIndex: targetIndex,
                  ...(isReturnToPrevious ? { returnToNodeIndex: targetIndex - 1 } : {}),
                  ...selfReview.metadata
                }
              },
              signature
            )
          });

          if (isReturnToPrevious) {
            const prevIdx = targetIndex - 1;
            nodes[prevIdx] = { ...nodes[prevIdx]!, approvedRoleKeys: [] };
            nodes[targetIndex] = { ...nodes[targetIndex]!, approvedRoleKeys: [] };
            nextNodeIndex = prevIdx;
          } else if (input.action === "reject") {
            nextStatus = "rejected";
            nextRoundStatus = "rejected";
            rejectedAt = now;
          } else {
            node.approvedRoleKeys = [review.identity.approvedRoleKey];
            if (parallel) {
              if (!activeApprovalNodeIndexes(nodes, round.currentNodeIndex).length) {
                nextStatus = "approved_pending_disbursement";
                nextRoundStatus = "approved";
                approvedAt = now;
              }
            } else {
              if (targetIndex + 1 >= nodes.length) {
                nextStatus = "approved_pending_disbursement";
                nextRoundStatus = "approved";
                nextNodeIndex = nodes.length;
                approvedAt = now;
              } else {
                nextNodeIndex = targetIndex + 1;
              }
            }
          }
        }

        await tx.approvalInstance.update({
          where: { id: round.id },
          data: {
            status: nextRoundStatus,
            currentNodeIndex: nextNodeIndex,
            frozenNodes: nodes as unknown as Prisma.InputJsonValue
          }
        });

        if (nextStatus !== row.status) {
          await tx.outboundLoan.update({
            where: { id: row.id },
            data: {
              status: nextStatus,
              ...(approvedAt ? { approvedAt } : {}),
              ...(rejectedAt ? { rejectedAt } : {}),
              ...(withdrawnAt ? { withdrawnAt } : {})
            }
          });
          if (nextStatus === "draft") {
            // Two-step update satisfies jg_outbound_loan_immutable (approval_pending->draft forbids
            // changing approvalInstanceId in the same statement; draft->draft clears it cleanly).
            await tx.outboundLoan.update({
              where: { id: row.id },
              data: { approvalInstanceId: null }
            });
          }
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: `outbound_loan.approval.${input.action}`,
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: row.id,
          metadata: {
            code: row.code,
            action: input.action,
            nodeIndex: resolvedNodeIndex,
            nextStatus,
            approvalInstanceId: round.id
          }
        });

        const roles = await this.activeRoles(tx, actorId);
        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: row.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
          filterCounterpartyKey: updated.counterpartyKey
        });
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          new Map(),
          rollingData,
          new Map()
        );
      },
      { label: "outbound_loan.act_approval", rethrowRawOnExhausted: true }
    );
  }

  async saveDraft(actorId: string, loanId: string, input: SaveOutboundLoanDraftDto) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借支持草稿保存");
        }

        const roles = await this.activeRoles(tx, actorId);
        await this.assertCanInitiateApprovalLoan(tx, actorId, roles, projectId);

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原申请人可以编辑对外出借草稿");
        }
        if (existing.status !== "draft") {
          throw new ConflictException("仅草稿状态的对外出借申请支持直接保存草稿");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("对外出借单据版本已变化，请刷新后再保存");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "对外出借申请",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoan", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = sha256Hex({
          draftOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          expectedRepayOn,
          preferredFundingChannel: input.preferredFundingChannel,
          reason,
          interestNote,
          note,
          evidenceFileId
        });

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: "draft",
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            expectedRepayOn,
            preferredFundingChannel: input.preferredFundingChannel,
            reason,
            interestNote,
            note,
            evidenceFileId,
            approvalInstanceId: null,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.draft.save",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            projectId,
            amountYuan
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
          filterCounterpartyKey: updated.counterpartyKey
        });
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          new Map(),
          rollingData,
          new Map()
        );
      },
      { label: "outbound_loan.save_draft", rethrowRawOnExhausted: true }
    );
  }

  async abandonDraft(actorId: string, loanId: string, input: AbandonOutboundLoanDraftDto) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const reason = optionalTrimmedText(input?.reason) ?? "申请人主动放弃草稿";

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借草稿支持放弃申请");
        }

        const roles = await this.activeRoles(tx, actorId);
        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原申请人可以放弃对外出借草稿");
        }
        if (existing.status !== "draft") {
          throw new ConflictException("仅草稿状态的对外出借申请支持放弃");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("对外出借单据版本已变化，请刷新后再操作");
        }

        const nextRevision = existing.revision + 1;
        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: "abandoned",
            approvalInstanceId: null,
            revision: nextRevision
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.draft.abandon",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            reason
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
          filterCounterpartyKey: updated.counterpartyKey
        });
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          new Map(),
          rollingData,
          new Map()
        );
      },
      { label: "outbound_loan.abandon_draft", rethrowRawOnExhausted: true }
    );
  }

  async resubmitApprovalLoan(actorId: string, loanId: string, input: ResubmitOutboundLoanDto) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借支持驳回/撤回重提");
        }

        const roles = await this.activeRoles(tx, actorId);
        await this.assertCanInitiateApprovalLoan(tx, actorId, roles, projectId);

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        // Fixed lock order #1 -> #2: sorted counterparty keys -> OutboundLoan
        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({
          where: { id }
        });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原申请人可以修改重提草稿、被驳回或已撤回的对外出借申请");
        }
        if (!["draft", "rejected", "withdrawn"].includes(existing.status)) {
          throw new ConflictException("仅草稿、已驳回或已撤回状态的对外出借申请支持修改重提");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("对外出借单据版本已变化，请刷新后再重提");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "对外出借申请",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoan", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const newApprovalInstanceId = randomUUID();
        const duties = outboundLoanApprovalDuties(projectId);
        const payloadFingerprint = sha256Hex({
          resubmitOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          expectedRepayOn,
          preferredFundingChannel: input.preferredFundingChannel,
          reason,
          interestNote,
          note,
          evidenceFileId
        });

        await tx.approvalInstance.create({
          data: {
            id: newApprovalInstanceId,
            flowType: OUTBOUND_LOAN_APPROVAL_FLOW_TYPE,
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: existing.id,
            status: "in_progress",
            currentNodeIndex: 0,
            frozenNodes: duties as unknown as Prisma.InputJsonValue,
            applicantUserId: actorId
          }
        });

        await tx.approvalActionLog.create({
          data: {
            approvalInstanceId: newApprovalInstanceId,
            actorUserId: actorId,
            action: "resubmit",
            comment: reason
          }
        });

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: "approval_pending",
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            expectedRepayOn,
            preferredFundingChannel: input.preferredFundingChannel,
            reason,
            interestNote,
            note,
            evidenceFileId,
            approvalInstanceId: newApprovalInstanceId,
            rejectedAt: null,
            withdrawnAt: null,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.approval.resubmit",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            projectId,
            amountYuan,
            approvalInstanceId: newApprovalInstanceId
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const rollingData = await this.loadRollingDataIfAuthorized(tx, roles, {
          filterCounterpartyKey: updated.counterpartyKey
        });
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          new Map(),
          rollingData,
          new Map()
        );
      },
      { label: "outbound_loan.resubmit_approval", rethrowRawOnExhausted: true }
    );
  }

  async attachEvidenceFile(
    actorId: string,
    loanId: string,
    input: AttachOutboundLoanEvidenceDto
  ) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const evidenceFileId = requiredTrimmedText(input.evidenceFileId, "请提供有效的附件文件编号");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const actor =
          typeof tx.user?.findUnique === "function"
            ? await tx.user.findUnique({
                where: { id: actorId },
                select: { isActive: true }
              })
            : { isActive: true };
        if (!actor?.isActive) {
          throw new ForbiddenException("仅原申请人、综合部主管或财务人员可补传对外出借协议附件");
        }
        const roles = await this.activeRoles(tx, actorId);
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: {
            id: true,
            entryMode: true,
            counterpartyKey: true,
            createdByUserId: true
          }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        const canAttachHeader =
          header.createdByUserId === actorId ||
          roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role));
        if (!canAttachHeader) {
          throw new ForbiddenException("仅原申请人、综合部主管或财务人员可补传对外出借协议附件");
        }
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借支持补传协议/借条附件");
        }

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        const canAttach =
          existing.createdByUserId === actorId ||
          roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role));
        if (!canAttach) {
          throw new ForbiddenException("仅原申请人、综合部主管或财务人员可补传对外出借协议附件");
        }
        if (existing.evidenceFileId) {
          throw new ConflictException("该笔对外出借已绑定协议/借条附件，不支持覆盖替换");
        }
        if (
          ![
            "approval_pending",
            "approved_pending_disbursement",
            "partially_disbursed",
            "disbursed"
          ].includes(existing.status)
        ) {
          throw new ConflictException("当前单据状态不允许补传协议/借条附件");
        }

        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: evidenceFileId,
          actorUserId: actorId,
          receiptLabel: "对外出借协议附件"
        });

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: { evidenceFileId }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.evidence.attach",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: { code: existing.code, evidenceFileId }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const accountIds = [
          ...(updated.accountId ? [updated.accountId] : []),
          ...updated.disbursements.map((disb) => disb.accountId)
        ];
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
          this.loadRollingDataIfAuthorized(tx, roles, {
            filterCounterpartyKey: updated.counterpartyKey
          }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.attach_evidence", rethrowRawOnExhausted: true }
    );
  }

  // ===========================================================================
  // Approval-Mode Disbursement: Execute, Attach Voucher, Reverse
  // ===========================================================================

  async disburse(actorId: string, loanId: string, input: DisburseOutboundLoanDto) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少放款幂等凭据");
    const scopeKey = requiredTrimmedText(input.scopeKey, "请选择放款资金账户");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "本次放款金额");
    const paymentMethod = requiredTrimmedText(input.paymentMethod, "请填写放款方式");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写放款核对依据");
    const voucherFileId = optionalTrimmedText(input.voucherFileId);
    const note = optionalTrimmedText(input.note);
    const trimmedProxyReason = optionalTrimmedText(input.directorProxyReason);
    const voidRemainingAfterPayment = input.voidRemainingAfterPayment === true;
    const voidRemainingReason = input.voidRemainingReason?.trim() ?? "";
    if (voidRemainingAfterPayment && (voidRemainingReason.length < 2 || voidRemainingReason.length > 500)) {
      throw new BadRequestException("勾选作废剩余未放款额度时，请填写作废原因（2-500字）");
    }

    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    assertAttachedBankFeeAccountEligible(scopeKey, bankFeeCents, input.feeSourceAllocations);
    if (bankFeeCents > 0n && input.openingTreatment !== "post_opening_deduct") {
      throw new BadRequestException(
        "核对日前已含期初不扣余额的放款登记不支持随单扣减银行手续费，请通过独立银行扣费登记"
      );
    }

    const payloadFingerprint = sha256Hex({
      loanId: id,
      scopeKey,
      openingTreatment: input.openingTreatment,
      expectedRegistrationId: optionalTrimmedText(input.expectedRegistrationId),
      amountYuan,
      paidOn: input.paidOn,
      paymentMethod,
      evidenceReference,
      voucherFileId,
      note,
      sourceAllocations: (input.sourceAllocations ?? [])
        .map((line) => ({
          sourceBatchId: line.sourceBatchId.trim(),
          amountYuan: line.amountYuan.trim()
        }))
        .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId)),
      ...(trimmedProxyReason ? { directorProxyReason: trimmedProxyReason } : {}),
      ...(voidRemainingAfterPayment ? { voidRemainingAfterPayment: true, voidRemainingReason } : {}),
      ...(bankFeeCents > 0n ? { bankFeeCents: bankFeeCents.toString() } : {})
    });

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const replay = await tx.outboundLoanDisbursement.findUnique({
            where: { idempotencyKey },
            select: {
              id: true,
              outboundLoanId: true,
              executedByUserId: true,
              payloadFingerprint: true
            }
          });
          if (replay) {
            if (
              replay.outboundLoanId !== id ||
              replay.executedByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一放款凭据不能用于不同的放款操作");
            }
            const roles = await this.activeRoles(tx, actorId);
            const loan = await tx.outboundLoan.findUniqueOrThrow({
              where: { id },
              include: LOAN_DETAIL_INCLUDE
            });
            const accountIds = [...new Set(loan.disbursements.map((d) => d.accountId))];
            const [contexts, rollingData, attachedBankFees] = await Promise.all([
              this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
              loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: loan.counterpartyKey }),
              this.loadAttachedBankFeesByLoanRows(tx, [loan])
            ]);
            return {
              disbursementId: replay.id,
              loan: await this.formatLoanView(
                tx,
                loan,
                actorId,
                roles,
                contexts,
                rollingData,
                attachedBankFees
              )
            };
          }
          if (onlyReplay) {
            throw new ConflictException("放款状态未确认，请刷新页面核实");
          }

          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(role))) {
            throw new ForbiddenException("仅出纳、财务主管或公共现金保管人（综合部主管）可办理对外出借放款");
          }

          const header = await tx.outboundLoan.findUnique({
            where: { id },
            select: { id: true, entryMode: true, counterpartyKey: true }
          });
          if (!header) throw new NotFoundException("对外出借单据不存在");
          if (header.entryMode !== "approval") {
            throw new ConflictException("补录型对外出借不支持通过审批放款接口再次放款");
          }

          const accountLookup = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: {
              company: { select: { id: true, name: true, isActive: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (
            !accountLookup ||
            (accountLookup.kind === "company" && !accountLookup.company?.isActive)
          ) {
            throw new ConflictException("所选实际放款资金账户不存在或已停用");
          }
          const accountKind = accountLookup.kind as "public_cash" | "company";
          if (bankFeeCents > 0n && accountKind !== "company") {
            throw new BadRequestException("公共现金账户不支持随单登记银行手续费");
          }

          // Fixed lock order: #1 counterparty -> #2 OutboundLoan -> #3 RegisteredFundAccount (ORDER BY id ASC)
          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
          );
          await lockFundAccountsInOrder(tx, [accountLookup.id]);

          const loan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id }
          });
          if (
            !loan.approvedAt ||
            !["approved_pending_disbursement", "partially_disbursed"].includes(loan.status)
          ) {
            throw new ConflictException("仅已审批待放款或部分放款状态的对外出借允许登记放款");
          }

          const nextDisbursedYuan = new RegisteredBalanceDecimal(
            loan.disbursedYuan.toFixed(4)
          ).plus(amountYuan);
          if (nextDisbursedYuan.gt(loan.amountYuan.toFixed(4))) {
            throw new ConflictException("本次放款金额超出该笔对外出借尚未放款的已审批余额");
          }

          // Enforce site-wide payment execution authority (7th category)
          const authority = await assertPaymentExecutionAuthority(tx, {
            actorUserId: actorId,
            accountKind,
            accountId: accountLookup.id,
            directorProxyReason: input.directorProxyReason,
            globalRoles: roles
          });

          // Enforce channel authority isolation when short-closing remaining undisbursed amount on payment
          if (voidRemainingAfterPayment) {
            await assertVoidRemainingAuthority(tx, {
              actorUserId: actorId,
              channel: loan.preferredFundingChannel === "public_cash" ? "public_cash" : "company",
              globalRoles: roles
            });
          }

          // Password confirmation mandatory for finance_director proxy or voidRemainingAfterPayment; also verify whenever supplied
          if (authority.mode === "director_proxy" || voidRemainingAfterPayment) {
            if (!input.confirmationPassword?.trim()) {
              throw new BadRequestException(
                voidRemainingAfterPayment
                  ? "按本次金额结清并作废剩余未放款额度必须输入本人当前密码二次确认"
                  : "财务主管代办对公放款必须输入本人当前密码二次确认"
              );
            }
            await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
          } else if (input.confirmationPassword?.trim()) {
            await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
          }

          const snapshot = await this.loadAccountSnapshot(tx, accountLookup.id);
          if (!snapshot.current) {
            throw new ConflictException("所选资金账户尚未完成期初余额核对登记，暂不可放款");
          }

          const dateCheck = validateDisbursementDateAndTreatment({
            paidOn: input.paidOn,
            openingTreatment: input.openingTreatment,
            anchorAsOfDate: snapshot.current.asOfDate,
            currentBalanceKnown: snapshot.current.balanceYuan !== null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            expectedRegistrationId: input.expectedRegistrationId,
            sourceAllocations: input.sourceAllocations,
            autoAllocateSources: input.autoAllocateSources,
            amountYuan
          });

          if (voucherFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: voucherFileId,
              actorUserId: actorId,
              receiptLabel: "对外出借放款回单"
            });
          }

          const now = new Date();
          const disbursementId = randomUUID();
          const disbCode = await nextDailySequentialCode(
            tx.outboundLoanDisbursement,
            `CJFK${chinaDateOnly(now).replaceAll("-", "")}-`,
            3
          );
          const accountNameSnapshot =
            accountKind === "public_cash"
              ? "公共现金"
              : (accountLookup.company?.name ?? accountLookup.scopeKey);

          let registrationId: string | null = null;
          let resolvedDisbAllocations: NormalizedOutboundLoanAllocationLine[] =
            dateCheck.normalizedAllocations;
          const sourceBatchIdMap = new Map<string, string>();

          if (input.openingTreatment === "post_opening_deduct") {
            if (snapshot.current.id !== dateCheck.expectedRegistrationId) {
              throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重新放款");
            }
            if (resolvedDisbAllocations.length === 0) {
              const available = await availableRegisteredBalance(tx, snapshot.current);
              const planned = planAccountSourceAllocations({
                available,
                amountYuan,
                context: {
                  accountKind,
                  payerCompanyId: accountKind === "company" ? accountLookup.companyEntityId : null,
                  isCrossCompanyProxy: false,
                  projectId: loan.projectId
                }
              });
              resolvedDisbAllocations = planned.allocations.map((line) => ({
                sourceBatchId: line.sourceBatchId,
                amountYuan: line.amountYuan
              }));
            }
            await this.assertSourceAllocationsAvailable(
              tx,
              snapshot.current,
              amountYuan,
              resolvedDisbAllocations
            );
            const deduction = await this.createPostOpeningDeductionRegistration(tx, {
              recordId: disbursementId,
              code: disbCode,
              accountId: accountLookup.id,
              currentRegistration: snapshot.current,
              latestVersion: snapshot.latestVersion,
              amountYuan,
              allocations: resolvedDisbAllocations,
              evidenceReference,
              reason: `对外出借放款（${loan.code} · ${disbCode}）`,
              reconciliationNote: `对外出借放款（${loan.borrowerNameSnapshot}）`,
              actorId,
              now,
              idempotencyKey: `outbound-loan-disb:${disbursementId}`,
              sourceBatchIdMap
            });
            registrationId = deduction.registrationId;
          }

          await tx.outboundLoanDisbursement.create({
            data: {
              id: disbursementId,
              code: disbCode,
              outboundLoanId: loan.id,
              status: "confirmed",
              fundingChannel: accountKind,
              openingTreatment: input.openingTreatment,
              anchorAsOfDate: snapshot.current.asOfDate,
              accountId: accountLookup.id,
              scopeKey: accountLookup.scopeKey,
              accountNameSnapshot,
              companyEntityId: accountKind === "company" ? accountLookup.companyEntityId : null,
              amountYuan,
              paidOn: input.paidOn,
              paymentMethod,
              directorProxyReason: authority.directorProxyReason,
              evidenceReference,
              voucherFileId,
              voucherUploadedAt: voucherFileId ? now : null,
              voucherUploadedByUserId: voucherFileId ? actorId : null,
              note,
              custodianUserId: accountKind === "public_cash" ? actorId : null,
              registrationId,
              executedByUserId: actorId,
              executedAt: now,
              idempotencyKey,
              payloadFingerprint
            }
          });

          if (input.openingTreatment === "post_opening_deduct") {
            await tx.outboundLoanDisbursementSourceAllocation.createMany({
              data: resolvedDisbAllocations.map((line) => ({
                id: randomUUID(),
                disbursementId,
                sourceBatchId: line.sourceBatchId,
                amountYuan: line.amountYuan
              }))
            });
          }

          const remainingAfterThis = new RegisteredBalanceDecimal(
            loan.amountYuan.toFixed(4)
          ).minus(nextDisbursedYuan);
          const didVoidRemaining = voidRemainingAfterPayment && remainingAfterThis.gt(0);
          const nextLoanStatus: OutboundLoanStatus =
            didVoidRemaining || nextDisbursedYuan.eq(loan.amountYuan.toFixed(4))
              ? "disbursed"
              : "partially_disbursed";

          await tx.outboundLoan.update({
            where: { id: loan.id },
            data: {
              disbursedYuan: nextDisbursedYuan,
              status: nextLoanStatus,
              ...(didVoidRemaining
                ? {
                    voidedRemainingYuan: remainingAfterThis,
                    closedShortAt: now,
                    closedShortByUserId: actorId,
                    closedShortReason: voidRemainingReason
                  }
                : {})
            }
          });

          if (didVoidRemaining) {
            await finalizeVoidRemainingSideEffects(tx, {
              audit: this.audit,
              actorUserId: actorId,
              domainAction: "outbound_loan.remaining_voided",
              businessType: "outbound_loan",
              businessId: loan.id,
              code: loan.code,
              projectId: loan.projectId,
              originalApprovedCents: BigInt(loan.amountYuan.mul(100).toFixed(0)),
              paidCents: BigInt(nextDisbursedYuan.mul(100).toFixed(0)),
              voidedRemainingCents: BigInt(remainingAfterThis.mul(100).toFixed(0)),
              reason: voidRemainingReason,
              applicantUserId: loan.createdByUserId,
              extraMetadata: {
                triggeredByDisbursementId: disbursementId,
                mode: "short_close_on_payment"
              }
            });
          }

          await this.enforceDisbursementDeductConstraints(
            tx,
            input.openingTreatment === "post_opening_deduct"
          );

          let attachedBankFee: {
            id: string;
            code: string;
            amountCents: bigint;
            registrationId: string | null;
          } | null = null;
          if (bankFeeCents > 0n) {
            if (!this.bankFees) {
              throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
            }
            const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
              actorId,
              accountId: accountLookup.id,
              expectedRegistrationId: registrationId,
              sourceBusinessType: "outbound_loan_disbursement",
              sourceBusinessId: disbursementId,
              sourceBusinessCodeSnapshot: disbCode,
              bankFeeCents,
              openingTreatment: "post_opening_deduct",
              occurredOn: input.paidOn,
              feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
                input.feeSourceAllocations,
                sourceBatchIdMap
              ),
              preferredSourceBatchIds: resolvedDisbAllocations.map(
                (line) => sourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId
              ),
              idempotencyKey: `outbound-loan-disb-bank-fee:${idempotencyKey}`,
              now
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

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan.disbursement.execute",
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: loan.id,
            metadata: {
              loanCode: loan.code,
              disbursementId,
              disbCode,
              scopeKey: accountLookup.scopeKey,
              fundingChannel: accountKind,
              openingTreatment: input.openingTreatment,
              amountYuan,
              paidOn: input.paidOn,
              registrationId,
              nextLoanStatus,
              ...paymentExecutionAuditMetadata(authority),
              ...(attachedBankFee
                ? {
                    attachedBankFee: {
                      id: attachedBankFee.id,
                      code: attachedBankFee.code,
                      amountCents: attachedBankFee.amountCents.toString(),
                      registrationId: attachedBankFee.registrationId
                    }
                  }
                : {})
            }
          });

          const updatedLoan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: loan.id },
            include: LOAN_DETAIL_INCLUDE
          });
          const accountIds = [...new Set(updatedLoan.disbursements.map((d) => d.accountId))];
          const [contexts, rollingData, attachedBankFees] = await Promise.all([
            this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
            loadAllOutboundLoanRollingData(tx, {
              filterCounterpartyKey: updatedLoan.counterpartyKey
            }),
            this.loadAttachedBankFeesByLoanRows(tx, [updatedLoan])
          ]);

          return {
            disbursementId,
            attachedBankFee: attachedBankFee
              ? {
                  id: attachedBankFee.id,
                  code: attachedBankFee.code,
                  amountCents: attachedBankFee.amountCents.toString(),
                  registrationId: attachedBankFee.registrationId
                }
              : null,
            loan: await this.formatLoanView(
              tx,
              updatedLoan,
              actorId,
              roles,
              contexts,
              rollingData,
              attachedBankFees
            )
          };
        },
        { label: "outbound_loan.disburse", rethrowRawOnExhausted: true }
      );

    try {
      const res = await run(false);
      if (voidRemainingAfterPayment) afterVoidRemainingCommitted();
      return res;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      throw error;
    }
  }

  async voidRemaining(
    actorId: string,
    loanId: string,
    input: VoidRemainingPaymentDto
  ) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const { reason, confirmationPassword } = validateVoidRemainingInputs(input);

    const view = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: {
            id: true,
            entryMode: true,
            counterpartyKey: true,
            preferredFundingChannel: true
          }
        });
        if (!header) throw new NotFoundException("对外出借单据不存在");
        if (header.entryMode !== "approval") {
          throw new ConflictException("仅事前审批型对外出借支持作废剩余未放款额度");
        }

        await assertVoidRemainingAuthority(tx, {
          actorUserId: actorId,
          channel: header.preferredFundingChannel === "public_cash" ? "public_cash" : "company",
          globalRoles: roles
        });
        await this.auth.confirmPassword(actorId, confirmationPassword, tx);

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const loan = await tx.outboundLoan.findUniqueOrThrow({
          where: { id }
        });
        if (
          !loan.approvedAt ||
          !["approved_pending_disbursement", "partially_disbursed"].includes(loan.status)
        ) {
          throw new ConflictException("仅已审批待放款或部分放款状态的对外出借允许作废未放款余额");
        }
        if ((loan.voidedRemainingYuan ?? new Prisma.Decimal(0)).gt(0) || loan.closedShortAt != null) {
          throw new ConflictException("该对外出借单已作废过剩余未放款额度，无需重复操作");
        }

        const remainingYuan = new RegisteredBalanceDecimal(loan.amountYuan.toFixed(4)).minus(
          loan.disbursedYuan.toFixed(4)
        );
        if (remainingYuan.lte(0)) {
          throw new ConflictException("该对外出借单已全部放款，无剩余额度可作废");
        }

        const now = new Date();
        const isZeroPaid = loan.disbursedYuan.eq(0);
        const nextStatus: OutboundLoanStatus = isZeroPaid ? "abandoned" : "disbursed";

        await tx.outboundLoan.update({
          where: { id: loan.id },
          data: {
            status: nextStatus,
            voidedRemainingYuan: remainingYuan,
            closedShortAt: now,
            closedShortByUserId: actorId,
            closedShortReason: reason
          }
        });

        await finalizeVoidRemainingSideEffects(tx, {
          audit: this.audit,
          actorUserId: actorId,
          domainAction: "outbound_loan.remaining_voided",
          businessType: "outbound_loan",
          businessId: loan.id,
          code: loan.code,
          projectId: loan.projectId,
          originalApprovedCents: BigInt(loan.amountYuan.mul(100).toFixed(0)),
          paidCents: BigInt(loan.disbursedYuan.mul(100).toFixed(0)),
          voidedRemainingCents: BigInt(remainingYuan.mul(100).toFixed(0)),
          reason,
          applicantUserId: loan.createdByUserId,
          extraMetadata: {
            mode: isZeroPaid ? "full_unpaid_void" : "short_close_standalone"
          }
        });

        const updatedLoan = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: loan.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const accountIds = [...new Set(updatedLoan.disbursements.map((d) => d.accountId))];
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updatedLoan.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updatedLoan])
        ]);

        return this.formatLoanView(
          tx,
          updatedLoan,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.void_remaining", rethrowRawOnExhausted: true }
    );

    afterVoidRemainingCommitted();
    return view;
  }

  async attachDisbursementVoucher(
    actorId: string,
    loanId: string,
    disbursementId: string,
    input: UploadDisbursementVoucherDto
  ) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const disbId = requiredTrimmedText(disbursementId, "请提供有效的放款记录编号");
    const voucherFileId = requiredTrimmedText(input.voucherFileId, "请提供有效的回单文件编号");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(role))) {
          throw new ForbiddenException("仅出纳、财务主管或综合部主管可补传对外出借放款回单");
        }

        const loan = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, code: true, counterpartyKey: true }
        });
        if (!loan) throw new NotFoundException("对外出借单据不存在");

        await acquireContributorLock(tx, loan.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${disbId} FOR UPDATE`
        );

        const disb = await tx.outboundLoanDisbursement.findUnique({
          where: { id: disbId },
          include: {
            account: {
              select: {
                id: true,
                kind: true,
                publicCashCustody: { select: { currentCustodianId: true } }
              }
            }
          }
        });
        if (!disb || disb.outboundLoanId !== loan.id) {
          throw new NotFoundException("对外出借放款记录不存在");
        }
        if (disb.status !== "confirmed") {
          throw new ConflictException("已冲销的放款记录不可补传回单");
        }
        if (disb.voucherFileId) {
          throw new ConflictException("该笔放款已绑定回单凭证，不支持重复覆盖");
        }

        if (disb.fundingChannel === "public_cash") {
          const isCustodian = resolvePublicCashCustodianFlag(
            roles,
            disb.account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
          if (!isCustodian && !roles.includes("finance_director")) {
            throw new ForbiddenException("公共现金放款回单仅限在任公共现金保管人或财务主管补传");
          }
        } else if (!roles.includes("finance_staff") && !roles.includes("finance_director")) {
          throw new ForbiddenException("对公户放款回单仅限出纳或财务主管补传");
        }

        await assertFundVoucherFileBindable({
          tx,
          files: this.files,
          fileId: voucherFileId,
          actorUserId: actorId,
          receiptLabel: "对外出借放款回单"
        });

        const now = new Date();
        await tx.outboundLoanDisbursement.update({
          where: { id: disb.id },
          data: {
            voucherFileId,
            voucherUploadedAt: now,
            voucherUploadedByUserId: actorId
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.disbursement.attach_voucher",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: loan.id,
          metadata: {
            loanCode: loan.code,
            disbursementId: disb.id,
            disbCode: disb.code,
            voucherFileId
          }
        });

        const updatedLoan = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: loan.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const accountIds = [...new Set(updatedLoan.disbursements.map((d) => d.accountId))];
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
          loadAllOutboundLoanRollingData(tx, {
            filterCounterpartyKey: updatedLoan.counterpartyKey
          }),
          this.loadAttachedBankFeesByLoanRows(tx, [updatedLoan])
        ]);

        return this.formatLoanView(
          tx,
          updatedLoan,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.attach_disbursement_voucher", rethrowRawOnExhausted: true }
    );
  }

  async reverseDisbursement(
    actorId: string,
    loanId: string,
    disbursementId: string,
    input: ReverseOutboundLoanDisbursementDto
  ) {
    const id = requiredTrimmedText(loanId, "请提供有效的对外出借单据编号");
    const disbId = requiredTrimmedText(disbursementId, "请提供有效的放款记录编号");
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少冲销幂等凭据");
    const reason = requiredTrimmedText(input.reason, "请填写冲销原因");
    const confirmationPassword = input.confirmationPassword;
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    if (!confirmationPassword) {
      throw new BadRequestException("冲销放款必须输入本人当前密码二次确认");
    }

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_REVERSE_ROLES.includes(role))) {
            throw new ForbiddenException("仅公共现金在任保管人（综合部主管）或财务主管可冲销放款");
          }

          const replay = await tx.outboundLoanDisbursement.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            select: {
              id: true,
              outboundLoanId: true,
              reversedByUserId: true,
              reversalReason: true
            }
          });
          if (replay) {
            if (
              replay.id !== disbId ||
              replay.outboundLoanId !== id ||
              replay.reversedByUserId !== actorId ||
              replay.reversalReason !== reason
            ) {
              throw new ConflictException("同一冲销凭据不能用于不同的放款冲销操作");
            }
            const loan = await tx.outboundLoan.findUniqueOrThrow({
              where: { id },
              include: LOAN_DETAIL_INCLUDE
            });
            const accountIds = [...new Set(loan.disbursements.map((d) => d.accountId))];
            const [contexts, rollingData, attachedBankFees] = await Promise.all([
              this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
              loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: loan.counterpartyKey }),
              this.loadAttachedBankFeesByLoanRows(tx, [loan])
            ]);
            return this.formatLoanView(
              tx,
              loan,
              actorId,
              roles,
              contexts,
              rollingData,
              attachedBankFees
            );
          }
          if (onlyReplay) {
            throw new ConflictException("放款冲销状态已变化，请刷新核对");
          }

          const disbHeader = await tx.outboundLoanDisbursement.findUnique({
            where: { id: disbId },
            select: {
              id: true,
              outboundLoanId: true,
              accountId: true,
              outboundLoan: { select: { counterpartyKey: true } }
            }
          });
          if (!disbHeader || disbHeader.outboundLoanId !== id) {
            throw new NotFoundException("对外出借放款记录不存在");
          }

          // Fixed lock order: #1 counterparty -> #2 OutboundLoan & Disb -> #3 RegisteredFundAccount
          await acquireContributorLock(tx, disbHeader.outboundLoan.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
          );
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoanDisbursement" WHERE id = ${disbId} FOR UPDATE`
          );
          await lockFundAccountsInOrder(tx, [disbHeader.accountId]);

          const existing = await tx.outboundLoanDisbursement.findUniqueOrThrow({
            where: { id: disbId },
            include: {
              outboundLoan: true,
              account: {
                select: {
                  id: true,
                  kind: true,
                  publicCashCustody: { select: { currentCustodianId: true } }
                }
              },
              registration: { select: { id: true, version: true } },
              sourceAllocations: { select: { sourceBatchId: true, amountYuan: true } }
            }
          });

          if (existing.status === "reversed" || existing.reversedAt !== null) {
            throw new ConflictException("该笔对外出借放款已冲销，请勿重复操作");
          }
          if (existing.outboundLoan.closedShortAt != null || (existing.outboundLoan.voidedRemainingYuan ?? new Prisma.Decimal(0)).gt(0)) {
            throw new ConflictException("该对外出借单已按实结清并作废剩余额度，禁止冲销放款记录");
          }

          const fundingChannel = existing.fundingChannel as OutboundLoanFundingChannel;
          const isCustodian =
            fundingChannel === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              existing.account.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );
          assertOutboundLoanReversalAuthority({
            channel: fundingChannel,
            roles,
            isCustodian,
            label: "对外出借放款"
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          await this.assertOutboundOriginReversible(tx, {
            originKind: "approved_disbursement",
            outboundLoanId: existing.outboundLoanId,
            outboundLoanDisbursementId: existing.id,
            counterpartyKey: existing.outboundLoan.counterpartyKey,
            originAmountYuan: existing.amountYuan.toFixed(4),
            label: "对外出借放款"
          });

          const reversedAt = new Date();
          let reversalRegistrationId: string | null = null;

          if (existing.openingTreatment === "post_opening_deduct") {
            if (!expectedRegistrationId) {
              throw new BadRequestException("冲销核对后扣减余额放款必须核对最新余额登记版本");
            }
            if (!existing.registration) {
              throw new ConflictException("该笔放款缺少原始资金登记凭证，不可冲销");
            }

            const reversal = await this.createPostOpeningDeductReversalRegistration(tx, {
              accountId: existing.accountId,
              expectedRegistrationId,
              originRegistrationVersion: existing.registration.version,
              allocations: existing.sourceAllocations.map((a) => ({
                sourceBatchId: a.sourceBatchId,
                amountYuan: a.amountYuan.toFixed(4)
              })),
              amountYuan: existing.amountYuan.toFixed(4),
              code: existing.code,
              recordId: existing.id,
              reason,
              actorId,
              reversedAt,
              idempotencyKey: `outbound-loan-disb-rev:${idempotencyKey}`,
              reconciliationNote: `冲销对外出借放款（${existing.code}）`
            });
            reversalRegistrationId = reversal.reversalRegistrationId;
          }

          await tx.outboundLoanDisbursement.update({
            where: { id: existing.id },
            data: {
              status: "reversed",
              reversedAt,
              reversedByUserId: actorId,
              reversalReason: reason,
              reversalRegistrationId,
              reversalIdempotencyKey: idempotencyKey
            }
          });

          const nextDisbursedYuan = new RegisteredBalanceDecimal(
            existing.outboundLoan.disbursedYuan.toFixed(4)
          ).minus(existing.amountYuan.toFixed(4));
          const nextLoanStatus: OutboundLoanStatus = nextDisbursedYuan.eq(0)
            ? "approved_pending_disbursement"
            : "partially_disbursed";

          await tx.outboundLoan.update({
            where: { id: existing.outboundLoanId },
            data: {
              disbursedYuan: nextDisbursedYuan,
              status: nextLoanStatus
            }
          });

          await this.enforceDisbursementReversalConstraints(
            tx,
            existing.openingTreatment === "post_opening_deduct"
          );

          // Cascade-reverse any attached corporate bank fee in the same transaction
          let reversedBankFeeId: string | null = null;
          if (this.bankFees && existing.fundingChannel === "company") {
            const feeRev = await this.bankFees.reverseAttachedInTransaction(tx, {
              actorId,
              sourceBusinessType: "outbound_loan_disbursement",
              sourceBusinessId: existing.id,
              expectedRegistrationId: reversalRegistrationId,
              reason: `随原单冲销对外出借放款（${existing.code}）：${reason}`,
              idempotencyKey: `outbound-loan-disb-fee-rev:${idempotencyKey}`,
              skipIfAlreadyReversed: true,
              now: reversedAt
            });
            reversedBankFeeId = feeRev?.id ?? null;
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan.disbursement.reverse",
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: existing.outboundLoanId,
            metadata: {
              loanCode: existing.outboundLoan.code,
              disbursementId: existing.id,
              disbCode: existing.code,
              amountYuan: existing.amountYuan.toFixed(4),
              reason,
              reversalRegistrationId,
              reversedBankFeeId,
              nextLoanStatus
            }
          });

          const updatedLoan = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: existing.outboundLoanId },
            include: LOAN_DETAIL_INCLUDE
          });
          const accountIds = [...new Set(updatedLoan.disbursements.map((d) => d.accountId))];
          const [contexts, rollingData, attachedBankFees] = await Promise.all([
            this.loadAccountReversalContexts(tx, accountIds, actorId, roles),
            loadAllOutboundLoanRollingData(tx, {
              filterCounterpartyKey: updatedLoan.counterpartyKey
            }),
            this.loadAttachedBankFeesByLoanRows(tx, [updatedLoan])
          ]);

          return this.formatLoanView(
            tx,
            updatedLoan,
            actorId,
            roles,
            contexts,
            rollingData,
            attachedBankFees
          );
        },
        { label: "outbound_loan.reverse_disbursement", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      throw error;
    }
  }

  // ===========================================================================
  // Backfill-Mode Outbound Loan (entryMode='backfill'): 5-State Dual-Track Lifecycle
  // ===========================================================================

  async createBackfill(actorId: string, input: CreateOutboundLoanBackfillDto) {
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少补录幂等凭据");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);
    if (bankFeeCents > 0n) {
      if (input.fundingChannel !== "company" || input.openingTreatment !== "post_opening_deduct") {
        throw new BadRequestException(
          "随单银行手续费仅支持我方公司对公户且核对日后扣减余额的补录出借"
        );
      }
      if (scopeKey) {
        assertAttachedBankFeeAccountEligible(scopeKey, bankFeeCents, input.feeSourceAllocations);
      }
    }

    const payloadFingerprint = sha256Hex({
      entryMode: "backfill",
      borrowerInput,
      projectId,
      amountYuan,
      disbursedOn: input.disbursedOn,
      expectedRepayOn,
      fundingChannel: input.fundingChannel,
      openingTreatment: input.openingTreatment,
      scopeKey,
      externalChannelLabel,
      expectedRegistrationId,
      reason,
      interestNote,
      evidenceReference,
      evidenceFileId,
      note,
      sourceAllocations: (input.sourceAllocations ?? [])
        .map((line) => ({
          sourceBatchId: line.sourceBatchId.trim(),
          amountYuan: line.amountYuan.trim()
        }))
        .sort((a, b) => a.sourceBatchId.localeCompare(b.sourceBatchId)),
      ...(bankFeeCents > 0n ? { bankFeeCents: bankFeeCents.toString() } : {})
    });

    let noticeQueued = false;
    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          noticeQueued = false;
          const replay = await tx.outboundLoan.findUnique({
            where: { idempotencyKey },
            include: LOAN_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.createdByUserId !== actorId ||
              replay.payloadFingerprint !== payloadFingerprint
            ) {
              throw new ConflictException("同一提交凭据不能用于不同的补录已出借请求");
            }
            const roles = await this.activeRoles(tx, actorId);
            const [contexts, rollingData, attachedBankFees] = await Promise.all([
              replay.accountId
                ? this.loadAccountReversalContexts(tx, [replay.accountId], actorId, roles)
                : Promise.resolve(new Map()),
              loadAllOutboundLoanRollingData(tx, {
                filterCounterpartyKey: replay.counterpartyKey
              }),
              this.loadAttachedBankFeesByLoanRows(tx, [replay])
            ]);
            return this.formatLoanView(
              tx,
              replay,
              actorId,
              roles,
              contexts,
              rollingData,
              attachedBankFees
            );
          }
          if (onlyReplay) {
            throw new ConflictException("补录单据状态未确认，请刷新页面核实");
          }

          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))) {
            throw new ForbiddenException("当前账号无权录入补录已出借记录");
          }

          let projectNameSnapshot: string | null = null;
          if (projectId) {
            const project = await tx.project.findFirst({
              where: { id: projectId, isActive: true },
              select: { id: true, name: true }
            });
            if (!project) {
              throw new BadRequestException("所选关联项目不存在或已停用");
            }
            projectNameSnapshot = project.name;
          }

          const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

          // Fixed lock order #1: lock counterpartyKey
          await acquireContributorLock(tx, borrower.counterpartyKey);

          let account: {
            id: string;
            scopeKey: string;
            kind: "public_cash" | "company";
            companyEntityId: string | null;
            company: { id: string; isActive: boolean; name: string } | null;
            publicCashCustody: { currentCustodianId: string } | null;
          } | null = null;

          if (input.fundingChannel !== "external_channel") {
            if (!scopeKey) {
              throw new BadRequestException("请选择实际放款的系统资金账户");
            }
            const found = await tx.registeredFundAccount.findUnique({
              where: { scopeKey },
              include: {
                company: { select: { id: true, isActive: true, name: true } },
                publicCashCustody: { select: { currentCustodianId: true } }
              }
            });
            if (!found || (found.kind === "company" && !found.company?.isActive)) {
              throw new ConflictException("所选系统资金账户不存在或已停用");
            }
            // Fixed lock order #3: lock RegisteredFundAccount
            await lockFundAccountsInOrder(tx, [found.id]);
            account = {
              id: found.id,
              scopeKey: found.scopeKey,
              kind: found.kind as "public_cash" | "company",
              companyEntityId: found.companyEntityId,
              company: found.company,
              publicCashCustody: found.publicCashCustody
            };
          }

          const isCustodian =
            account?.kind === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              account.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );

          const governance = resolveOutboundLoanBackfillCreateGovernance({
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            roles,
            isCustodian
          });

          if (!governance.directConfirm && bankFeeCents > 0n) {
            throw new BadRequestException(
              "出纳提报待复核单据时无需预先填写随单银行手续费，请由财务主管复核确认扣款时统一登记"
            );
          }

          if (governance.requiresPassword) {
            if (!input.confirmationPassword?.trim()) {
              throw new BadRequestException("直接确认生效必须输入本人当前密码二次确认");
            }
            await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
          }

          let currentRegistration: RegistrationWithSources | null = null;
          let latestVersion = 0;
          let normalizedAllocations: NormalizedOutboundLoanAllocationLine[] = [];

          if (account) {
            const snapshot = await this.loadAccountSnapshot(tx, account.id);
            currentRegistration = snapshot.current;
            latestVersion = snapshot.latestVersion;

            const validated = validateOutboundLoanBackfillChannelAndDatePolicy({
              fundingChannel: input.fundingChannel,
              openingTreatment: input.openingTreatment,
              disbursedOn: input.disbursedOn,
              scopeKey,
              externalChannelLabel,
              expectedRegistrationId,
              sourceAllocations: input.sourceAllocations,
              amountYuan,
              systemAccountKind: account.kind,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              currentBalanceKnown: currentRegistration?.balanceYuan != null,
              hasPendingCorrection: snapshot.hasPendingCorrection
            });
            normalizedAllocations = validated.normalizedAllocations;

            if (governance.directConfirm && input.openingTreatment === "post_opening_deduct") {
              if (!expectedRegistrationId) {
                throw new BadRequestException("核对后扣减余额实付必须核对最新余额登记版本");
              }
              if (!currentRegistration || currentRegistration.id !== expectedRegistrationId) {
                throw new ConflictException("所选资金账户余额登记版本已变化，请刷新后重试");
              }
              if (input.autoAllocateSources === true && (input.sourceAllocations?.length ?? 0) > 0) {
                throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
              }
              if (input.autoAllocateSources !== true && (input.sourceAllocations?.length ?? 0) > 0) {
                normalizedAllocations = normalizeOutboundLoanSourceAllocations(
                  input.sourceAllocations,
                  amountYuan
                );
              } else {
                const available = await availableRegisteredBalance(tx, currentRegistration);
                const planned = planAccountSourceAllocations({
                  available,
                  amountYuan,
                  context: {
                    accountKind: account.kind,
                    payerCompanyId: account.kind === "company" ? account.companyEntityId : null,
                    isCrossCompanyProxy: false,
                    projectId
                  }
                });
                normalizedAllocations = planned.allocations.map((line) => ({
                  sourceBatchId: line.sourceBatchId,
                  amountYuan: line.amountYuan
                }));
              }
              await this.assertSourceAllocationsAvailable(
                tx,
                currentRegistration,
                amountYuan,
                normalizedAllocations
              );
            }
          } else {
            validateOutboundLoanBackfillChannelAndDatePolicy({
              fundingChannel: input.fundingChannel,
              openingTreatment: input.openingTreatment,
              disbursedOn: input.disbursedOn,
              scopeKey,
              externalChannelLabel,
              expectedRegistrationId,
              sourceAllocations: input.sourceAllocations,
              amountYuan
            });
          }

          if (evidenceFileId) {
            await assertFundVoucherFileBindable({
              tx,
              files: this.files,
              fileId: evidenceFileId,
              actorUserId: actorId,
              receiptLabel: "补录已出借"
            });
          }

          const recordId = randomUUID();
          const now = new Date();
          const code = await nextDailySequentialCode(
            tx.outboundLoan,
            `CJBL${chinaDateOnly(now).replaceAll("-", "")}-`,
            3
          );
          const accountNameSnapshot = account
            ? account.kind === "public_cash"
              ? "公共现金"
              : (account.company?.name ?? account.scopeKey)
            : null;
          const custodianUserId =
            account?.kind === "public_cash" && governance.actorTrack === "custodian"
              ? actorId
              : null;

          let registrationId: string | null = null;
          const sourceBatchIdMap = new Map<string, string>();
          if (governance.directConfirm && input.openingTreatment === "post_opening_deduct") {
            const deduction = await this.createPostOpeningDeductionRegistration(tx, {
              recordId,
              code,
              accountId: account!.id,
              currentRegistration: currentRegistration!,
              latestVersion,
              amountYuan,
              allocations: normalizedAllocations,
              evidenceReference,
              reason: `补录已出借实付扣减（${code} · ${borrower.borrowerNameSnapshot}）`,
              reconciliationNote: `补录已出借实付（${borrower.borrowerNameSnapshot}）`,
              actorId,
              now,
              idempotencyKey: `outbound-loan-backfill-deduct:${recordId}`,
              sourceBatchIdMap
            });
            registrationId = deduction.registrationId;
          }

          await tx.outboundLoan.create({
            data: {
              id: recordId,
              code,
              entryMode: "backfill",
              status: initialSixStateReviewStatus({ directConfirm: governance.directConfirm }),
              revision: 1,
              counterpartyKey: borrower.counterpartyKey,
              borrowerKind: borrower.borrowerKind,
              borrowerNameSnapshot: borrower.borrowerNameSnapshot,
              borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
              borrowerUserId: borrower.borrowerUserId,
              projectId,
              projectNameSnapshot,
              amountYuan,
              disbursedYuan: "0.0000",
              expectedRepayOn,
              preferredFundingChannel: null,
              reason,
              interestNote,
              note,
              evidenceFileId,
              disbursedOn: input.disbursedOn,
              fundingChannel: input.fundingChannel,
              openingTreatment: input.openingTreatment,
              anchorAsOfDate: currentRegistration?.asOfDate ?? null,
              accountId: account?.id ?? null,
              scopeKey: account?.scopeKey ?? null,
              accountNameSnapshot,
              companyEntityId: account?.companyEntityId ?? null,
              externalChannelLabel,
              evidenceReference,
              custodianUserId,
              registrationId,
              createdByUserId: actorId,
              confirmedAt: governance.directConfirm ? now : null,
              confirmedByUserId: governance.directConfirm ? actorId : null,
              reviewNote: governance.directConfirm ? "本人经密码二次确认直接生效" : null,
              idempotencyKey,
              payloadFingerprint
            }
          });

          if (governance.directConfirm && input.openingTreatment === "post_opening_deduct") {
            await tx.outboundLoanBackfillSourceAllocation.createMany({
              data: normalizedAllocations.map((line) => ({
                id: randomUUID(),
                outboundLoanId: recordId,
                sourceBatchId: line.sourceBatchId,
                amountYuan: line.amountYuan
              }))
            });
            await this.enforceBackfillDeductConstraints(tx);
          }

          let attachedBankFee: {
            id: string;
            code: string;
            amountCents: bigint;
            registrationId: string | null;
          } | null = null;
          if (
            governance.directConfirm &&
            input.openingTreatment === "post_opening_deduct" &&
            bankFeeCents > 0n
          ) {
            if (!this.bankFees) {
              throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
            }
            const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
              actorId,
              accountId: account!.id,
              expectedRegistrationId: registrationId,
              sourceBusinessType: "outbound_loan_backfill",
              sourceBusinessId: recordId,
              sourceBusinessCodeSnapshot: code,
              bankFeeCents,
              openingTreatment: "post_opening_deduct",
              occurredOn: input.disbursedOn,
              feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
                input.feeSourceAllocations,
                sourceBatchIdMap
              ),
              preferredSourceBatchIds: normalizedAllocations.map(
                (line) => sourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId
              ),
              idempotencyKey: `outbound-loan-backfill-bank-fee:${idempotencyKey}`,
              now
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

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: governance.directConfirm
              ? "outbound_loan.backfill.create_confirmed"
              : "outbound_loan.backfill.submit",
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: recordId,
            metadata: {
              code,
              counterpartyKey: borrower.counterpartyKey,
              fundingChannel: input.fundingChannel,
              openingTreatment: input.openingTreatment,
              amountYuan,
              registrationId,
              ...(attachedBankFee
                ? {
                    attachedBankFee: {
                      id: attachedBankFee.id,
                      code: attachedBankFee.code,
                      amountCents: attachedBankFee.amountCents.toString(),
                      registrationId: attachedBankFee.registrationId
                    }
                  }
                : {})
            }
          });

          if (!governance.directConfirm && this.reviewNotifications) {
            noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
              reviewKind: "outbound_loan_backfill",
              businessId: recordId,
              revision: 1,
              actorUserId: actorId
            });
          }

          const created = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: recordId },
            include: LOAN_DETAIL_INCLUDE
          });
          const [contexts, rollingData, attachedBankFees] = await Promise.all([
            created.accountId
              ? this.loadAccountReversalContexts(tx, [created.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: created.counterpartyKey }),
            this.loadAttachedBankFeesByLoanRows(tx, [created])
          ]);
          return this.formatLoanView(
            tx,
            created,
            actorId,
            roles,
            contexts,
            rollingData,
            attachedBankFees
          );
        },
        { label: "outbound_loan.create_backfill", rethrowRawOnExhausted: true }
      );

    try {
      const result = await run(false);
      if (noticeQueued) void this.reviewNotifications?.afterCommit();
      return result;
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        const result = await run(true);
        if (noticeQueued) void this.reviewNotifications?.afterCommit();
        return result;
      }
      throw error;
    }
  }

  async confirmBackfill(
    actorId: string,
    recordId: string,
    input: ConfirmOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const reviewNote = requiredTrimmedText(input.reviewNote, "请填写财务主管复核意见");
    const bankFeeCents = parseOptionalAttachedBankFeeCents(input.bankFeeCents);

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以复核确认待审的补录已出借单据");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true, accountId: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        // Fixed lock order: #1 counterparty -> #2 OutboundLoan -> #3 RegisteredFundAccount
        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );
        if (header.accountId) {
          await lockFundAccountsInOrder(tx, [header.accountId]);
        }

        const existing = await tx.outboundLoan.findUniqueOrThrow({
          where: { id },
          include: LOAN_DETAIL_INCLUDE
        });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "confirm",
          "只有待财务主管复核状态的补录记录允许确认生效"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再确认");
        }

        const openingTreatment = existing.openingTreatment as OutboundLoanDeductOpeningTreatment;
        const governance = resolveOutboundLoanBackfillConfirmGovernance({
          openingTreatment,
          roles
        });

        if (bankFeeCents > 0n) {
          if (
            existing.fundingChannel !== "company" ||
            openingTreatment !== "post_opening_deduct"
          ) {
            throw new BadRequestException(
              "随单银行手续费仅支持我方公司对公户且核对日后扣减余额的补录出借"
            );
          }
          if (existing.scopeKey) {
            assertAttachedBankFeeAccountEligible(
              existing.scopeKey,
              bankFeeCents,
              input.feeSourceAllocations
            );
          }
        }

        if (governance.requiresPassword) {
          if (!input.confirmationPassword?.trim()) {
            throw new BadRequestException("确认扣减当前余额的补录已出借必须输入本人当前密码二次确认");
          }
          await this.auth.confirmPassword(actorId, input.confirmationPassword, tx);
        }

        const now = new Date();
        let registrationId: string | null = null;
        let normalizedAllocations: NormalizedOutboundLoanAllocationLine[] = [];
        const sourceBatchIdMap = new Map<string, string>();

        if (openingTreatment === "post_opening_deduct") {
          if (!existing.accountId) {
            throw new ConflictException("核对后扣减余额补录缺少系统资金账户");
          }
          const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);
          if (!expectedRegistrationId) {
            throw new BadRequestException("确认核对后扣减余额时必须核对最新余额登记版本");
          }
          if (input.autoAllocateSources === true && (input.sourceAllocations?.length ?? 0) > 0) {
            throw new BadRequestException("开启自动分配资金来源时不能同时手工指定来源分摊");
          }

          const snapshot = await this.loadAccountSnapshot(tx, existing.accountId);
          if (snapshot.hasPendingCorrection) {
            throw new ConflictException("该资金账户存在待复核的余额核对更正，请先完成复核后再扣减余额");
          }
          if (!snapshot.current || snapshot.current.balanceYuan === null) {
            throw new ConflictException("账户余额待核对（未知），暂不可确认扣减当前余额");
          }
          if (snapshot.current.id !== expectedRegistrationId) {
            throw new ConflictException("资金登记版本已变化，请刷新后重新确认扣减");
          }
          if (existing.disbursedOn! < snapshot.current.asOfDate) {
            throw new ConflictException(
              `实际出借日期（${existing.disbursedOn}）早于该账户最新核对日期（${snapshot.current.asOfDate}），请退回由制单人作废后重录`
            );
          }
          if (existing.anchorAsOfDate !== snapshot.current.asOfDate) {
            throw new ConflictException("该资金账户最新核对基准日已更新，请退回由制单人重新核对并重提");
          }

          if (input.autoAllocateSources !== true && (input.sourceAllocations?.length ?? 0) > 0) {
            normalizedAllocations = normalizeOutboundLoanSourceAllocations(
              input.sourceAllocations,
              existing.amountYuan.toFixed(4)
            );
          } else {
            const available = await availableRegisteredBalance(tx, snapshot.current);
            const planned = planAccountSourceAllocations({
              available,
              amountYuan: existing.amountYuan.toFixed(4),
              context: {
                accountKind: existing.fundingChannel === "public_cash" ? "public_cash" : "company",
                payerCompanyId: existing.companyEntityId,
                isCrossCompanyProxy: false,
                projectId: existing.projectId
              }
            });
            normalizedAllocations = planned.allocations.map((line) => ({
              sourceBatchId: line.sourceBatchId,
              amountYuan: line.amountYuan
            }));
          }

          await this.assertSourceAllocationsAvailable(
            tx,
            snapshot.current,
            existing.amountYuan.toFixed(4),
            normalizedAllocations
          );

          const deduction = await this.createPostOpeningDeductionRegistration(tx, {
            recordId: existing.id,
            code: existing.code,
            accountId: existing.accountId,
            currentRegistration: snapshot.current,
            latestVersion: snapshot.latestVersion,
            amountYuan: existing.amountYuan.toFixed(4),
            allocations: normalizedAllocations,
            evidenceReference: existing.evidenceReference!,
            reason: `补录已出借复核实付扣减（${existing.code} · ${existing.borrowerNameSnapshot}）`,
            reconciliationNote: `补录已出借复核实付（${existing.borrowerNameSnapshot}）`,
            actorId,
            now,
            idempotencyKey: `outbound-loan-backfill-confirm:${existing.id}:${existing.revision}`,
            sourceBatchIdMap
          });
          registrationId = deduction.registrationId;
        }

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            confirmedAt: now,
            confirmedByUserId: actorId,
            reviewNote,
            ...(registrationId ? { registrationId } : {})
          }
        });

        if (openingTreatment === "post_opening_deduct") {
          await tx.outboundLoanBackfillSourceAllocation.createMany({
            data: normalizedAllocations.map((line) => ({
              id: randomUUID(),
              outboundLoanId: existing.id,
              sourceBatchId: line.sourceBatchId,
              amountYuan: line.amountYuan
            }))
          });
          await this.enforceBackfillDeductConstraints(tx);
        }

        let attachedBankFeeId: string | null = null;
        if (openingTreatment === "post_opening_deduct" && bankFeeCents > 0n) {
          if (!this.bankFees) {
            throw new ServiceUnavailableException("银行手续费记账服务暂不可用，请稍后重试");
          }
          const feeRecord = await this.bankFees.recordAttachedInTransaction(tx, {
            actorId,
            accountId: existing.accountId!,
            expectedRegistrationId: registrationId,
            sourceBusinessType: "outbound_loan_backfill",
            sourceBusinessId: existing.id,
            sourceBusinessCodeSnapshot: existing.code,
            bankFeeCents,
            openingTreatment: "post_opening_deduct",
            occurredOn: existing.disbursedOn!,
            feeSourceAllocations: mapBankFeeAllocationsAcrossBatchLineage(
              input.feeSourceAllocations,
              sourceBatchIdMap
            ),
            preferredSourceBatchIds: normalizedAllocations.map(
              (line) => sourceBatchIdMap.get(line.sourceBatchId) ?? line.sourceBatchId
            ),
            idempotencyKey: `outbound-loan-backfill-confirm-fee:${existing.id}:${existing.revision}`,
            now
          });
          attachedBankFeeId = feeRecord?.id ?? null;
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.confirm",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            reviewNote,
            registrationId,
            attachedBankFeeId
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.confirm_backfill", rethrowRawOnExhausted: true }
    );
  }

  async returnBackfill(
    actorId: string,
    recordId: string,
    input: ReturnOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const returnReason = requiredTrimmedText(input.returnReason, "请填写退回原因");

    let noticeQueued = false;
    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.includes("finance_director")) {
          throw new ForbiddenException("只有财务主管可以退回待复核的补录已出借单据");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "return",
          "只有待财务主管复核状态的补录记录可以退回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再退回");
        }

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            returnedAt: new Date(),
            returnedByUserId: actorId,
            returnReason
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.return",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: { code: existing.code, revision: existing.revision, returnReason }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queueReturned(tx, {
            reviewKind: "outbound_loan_backfill",
            businessId: existing.id,
            revision: existing.revision,
            recipientUserId: existing.createdByUserId,
            actorUserId: actorId
          });
        }

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.return_backfill", rethrowRawOnExhausted: true }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdrawBackfill(
    actorId: string,
    recordId: string,
    input: WithdrawOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const reason = optionalTrimmedText(input?.reason) ?? "发起人主动撤回";

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权撤回补录已出借单据");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可撤回待复核的补录已出借记录");
        }
        const nextStatus = sixStateReviewStateAfterAction(existing.status, "withdraw", (state) =>
          state === "confirmed"
            ? "该补录已出借记录已复核生效，不可撤回"
            : "只有待财务主管复核状态的补录记录可以撤回"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再撤回");
        }

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.withdraw",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: existing.revision,
            previousStatus: existing.status,
            nextStatus,
            reason
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.withdraw_backfill", rethrowRawOnExhausted: true }
    );
  }

  async saveBackfillDraft(
    actorId: string,
    recordId: string,
    input: SaveOutboundLoanBackfillDraftDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权编辑补录已出借草稿");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        // Fixed lock order: #1 sorted counterparty keys -> #2 OutboundLoan -> #3 RegisteredFundAccount
        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以编辑补录已出借草稿");
        }
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "edit_draft",
          "只有草稿状态的补录记录支持直接保存草稿"
        );
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后再保存");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (input.fundingChannel !== "external_channel") {
          if (!scopeKey) {
            throw new BadRequestException("请选择实际放款的系统资金账户");
          }
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await lockFundAccountsInOrder(tx, [found.id]);
          account = {
            id: found.id,
            scopeKey: found.scopeKey,
            kind: found.kind as "public_cash" | "company",
            companyEntityId: found.companyEntityId,
            company: found.company,
            publicCashCustody: found.publicCashCustody
          };
        }

        const isCustodian =
          account?.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: input.fundingChannel,
          openingTreatment: input.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: RegistrationWithSources | null = null;
        let normalizedDraftAllocations: NormalizedOutboundLoanAllocationLine[] = [];
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          const validated = validateOutboundLoanBackfillChannelAndDatePolicy({
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            disbursedOn: input.disbursedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            sourceAllocations: input.autoAllocateSources === true ? undefined : input.sourceAllocations,
            amountYuan,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanDeductOpeningTreatment
          });
          if (
            input.openingTreatment === "post_opening_deduct" &&
            input.autoAllocateSources !== true &&
            validated.normalizedAllocations.length > 0
          ) {
            if (!currentRegistration) {
              throw new ConflictException("所选资金账户尚未完成期初余额核对登记");
            }
            const validSourceIds = new Set(currentRegistration.sources.map((s) => s.id));
            if (validated.normalizedAllocations.some((line) => !validSourceIds.has(line.sourceBatchId))) {
              throw new ConflictException("所选资金来源批次不属于当前账户最新余额登记，请刷新后重选");
            }
            normalizedDraftAllocations = validated.normalizedAllocations;
          }
        } else {
          validateOutboundLoanBackfillChannelAndDatePolicy({
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            disbursedOn: input.disbursedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            sourceAllocations: input.sourceAllocations,
            amountYuan,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanDeductOpeningTreatment
          });
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "补录已出借",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoan", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = sha256Hex({
          draftOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          disbursedOn: input.disbursedOn,
          expectedRepayOn,
          fundingChannel: input.fundingChannel,
          openingTreatment: input.openingTreatment,
          scopeKey,
          externalChannelLabel,
          reason,
          interestNote,
          evidenceReference,
          evidenceFileId,
          note,
          sourceAllocations: normalizedDraftAllocations
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey)
          : null;

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            disbursedOn: input.disbursedOn,
            expectedRepayOn,
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel,
            reason,
            interestNote,
            evidenceReference,
            evidenceFileId,
            note,
            payloadFingerprint
          }
        });

        // Rebuild OutboundLoanBackfillSourceAllocation child rows for draft persistence
        if (typeof tx.outboundLoanBackfillSourceAllocation?.deleteMany === "function") {
          await tx.outboundLoanBackfillSourceAllocation.deleteMany({
            where: { outboundLoanId: existing.id }
          });
        }
        if (
          normalizedDraftAllocations.length > 0 &&
          typeof tx.outboundLoanBackfillSourceAllocation?.createMany === "function"
        ) {
          await tx.outboundLoanBackfillSourceAllocation.createMany({
            data: normalizedDraftAllocations.map((line) => ({
              id: randomUUID(),
              outboundLoanId: existing.id,
              sourceBatchId: line.sourceBatchId,
              amountYuan: line.amountYuan
            }))
          });
        }

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.draft.save",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            allocationCount: normalizedDraftAllocations.length
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.save_backfill_draft", rethrowRawOnExhausted: true }
    );
  }

  async resubmitBackfill(
    actorId: string,
    recordId: string,
    input: ResubmitOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const amountYuan = normalizePositiveOutboundLoanAmountYuan(input.amountYuan, "出借金额");
    const expectedRepayOn = normalizeOptionalExpectedRepayOn(input.expectedRepayOn);
    const reason = requiredTrimmedText(input.reason, "请填写借款事由");
    const evidenceReference = requiredTrimmedText(input.evidenceReference, "请填写核对文字依据");
    const interestNote = optionalTrimmedText(input.interestNote);
    const note = optionalTrimmedText(input.note);
    const evidenceFileId = optionalTrimmedText(input.evidenceFileId);
    const projectId = optionalTrimmedText(input.projectId);
    const scopeKey = optionalTrimmedText(input.scopeKey);
    const externalChannelLabel = optionalTrimmedText(input.externalChannelLabel);
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    const borrowerInput = normalizeBorrowerSelectionInput({
      borrowerKind: input.borrowerKind,
      borrowerBusinessPartyId: input.borrowerBusinessPartyId,
      borrowerUserId: input.borrowerUserId,
      borrowerName: input.borrowerName
    });

    let noticeQueued = false;
    const result = await withSerializableRetry(
      this.prisma,
      async (tx) => {
        noticeQueued = false;
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权修改重提补录已出借单据");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        const borrower = await resolveBorrowerIdentity(tx, borrowerInput);

        // Fixed lock order: #1 sorted counterparty keys -> #2 OutboundLoan -> #3 RegisteredFundAccount
        await acquireContributorLocksInOrder(tx, [
          header.counterpartyKey,
          borrower.counterpartyKey
        ]);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "resubmit",
          "只有草稿或已退回状态的补录记录允许修改重提"
        );
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以修改重提该补录记录");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        let projectNameSnapshot: string | null = null;
        if (projectId) {
          const project = await tx.project.findFirst({
            where: { id: projectId, isActive: true },
            select: { id: true, name: true }
          });
          if (!project) {
            throw new BadRequestException("所选关联项目不存在或已停用");
          }
          projectNameSnapshot = project.name;
        }

        let account: {
          id: string;
          scopeKey: string;
          kind: "public_cash" | "company";
          companyEntityId: string | null;
          company: { id: string; isActive: boolean; name: string } | null;
          publicCashCustody: { currentCustodianId: string } | null;
        } | null = null;

        if (input.fundingChannel !== "external_channel") {
          if (!scopeKey) {
            throw new BadRequestException("请选择实际放款的系统资金账户");
          }
          const found = await tx.registeredFundAccount.findUnique({
            where: { scopeKey },
            include: {
              company: { select: { id: true, isActive: true, name: true } },
              publicCashCustody: { select: { currentCustodianId: true } }
            }
          });
          if (!found || (found.kind === "company" && !found.company?.isActive)) {
            throw new ConflictException("所选系统资金账户不存在或已停用");
          }
          await lockFundAccountsInOrder(tx, [found.id]);
          account = {
            id: found.id,
            scopeKey: found.scopeKey,
            kind: found.kind as "public_cash" | "company",
            companyEntityId: found.companyEntityId,
            company: found.company,
            publicCashCustody: found.publicCashCustody
          };
        }

        const isCustodian =
          account?.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        resolveOutboundLoanBackfillCreateGovernance({
          fundingChannel: input.fundingChannel,
          openingTreatment: input.openingTreatment,
          roles,
          isCustodian
        });

        let currentRegistration: RegistrationWithSources | null = null;
        if (account) {
          const snapshot = await this.loadAccountSnapshot(tx, account.id);
          currentRegistration = snapshot.current;

          validateOutboundLoanBackfillChannelAndDatePolicy({
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            disbursedOn: input.disbursedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            sourceAllocations: input.sourceAllocations,
            amountYuan,
            systemAccountKind: account.kind,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            currentBalanceKnown: currentRegistration?.balanceYuan != null,
            hasPendingCorrection: snapshot.hasPendingCorrection,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanDeductOpeningTreatment
          });
        } else {
          validateOutboundLoanBackfillChannelAndDatePolicy({
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            disbursedOn: input.disbursedOn,
            scopeKey,
            externalChannelLabel,
            expectedRegistrationId,
            sourceAllocations: input.sourceAllocations,
            amountYuan,
            isResubmit: true,
            previousOpeningTreatment:
              existing.openingTreatment as OutboundLoanDeductOpeningTreatment
          });
        }

        if (evidenceFileId) {
          await assertFundVoucherFileBindable({
            tx,
            files: this.files,
            fileId: evidenceFileId,
            actorUserId: actorId,
            receiptLabel: "补录已出借",
            keepExistingFileId: existing.evidenceFileId,
            excludeSelf: { table: "OutboundLoan", id: existing.id }
          });
        }

        const nextRevision = existing.revision + 1;
        const payloadFingerprint = sha256Hex({
          resubmitOf: existing.id,
          revision: nextRevision,
          borrowerInput,
          projectId,
          amountYuan,
          disbursedOn: input.disbursedOn,
          expectedRepayOn,
          fundingChannel: input.fundingChannel,
          openingTreatment: input.openingTreatment,
          scopeKey,
          externalChannelLabel,
          reason,
          interestNote,
          evidenceReference,
          evidenceFileId,
          note
        });
        const accountNameSnapshot = account
          ? account.kind === "public_cash"
            ? "公共现金"
            : (account.company?.name ?? account.scopeKey)
          : null;

        // Clear any draft-saved source allocations before transitioning to pending_review;
        // confirmed deduction & source allocations are finalized by finance_director at confirmBackfill.
        if (typeof tx.outboundLoanBackfillSourceAllocation?.deleteMany === "function") {
          await tx.outboundLoanBackfillSourceAllocation.deleteMany({
            where: { outboundLoanId: existing.id }
          });
        }

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey,
            borrowerKind: borrower.borrowerKind,
            borrowerNameSnapshot: borrower.borrowerNameSnapshot,
            borrowerBusinessPartyId: borrower.borrowerBusinessPartyId,
            borrowerUserId: borrower.borrowerUserId,
            projectId,
            projectNameSnapshot,
            amountYuan,
            disbursedOn: input.disbursedOn,
            expectedRepayOn,
            fundingChannel: input.fundingChannel,
            openingTreatment: input.openingTreatment,
            anchorAsOfDate: currentRegistration?.asOfDate ?? null,
            accountId: account?.id ?? null,
            scopeKey: account?.scopeKey ?? null,
            accountNameSnapshot,
            companyEntityId: account?.companyEntityId ?? null,
            externalChannelLabel,
            reason,
            interestNote,
            evidenceReference,
            evidenceFileId,
            note,
            ...CLEARED_SIX_STATE_RETURN_FIELDS,
            payloadFingerprint
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.resubmit",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            previousStatus: existing.status,
            revision: nextRevision,
            counterpartyKey: borrower.counterpartyKey
          }
        });

        if (this.reviewNotifications) {
          noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
            reviewKind: "outbound_loan_backfill",
            businessId: existing.id,
            revision: nextRevision,
            actorUserId: actorId
          });
        }

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.resubmit_backfill", rethrowRawOnExhausted: true }
    );
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async cancelBackfill(
    actorId: string,
    recordId: string,
    input: CancelOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");

    return withSerializableRetry(
      this.prisma,
      async (tx) => {
        const roles = await this.activeRoles(tx, actorId);
        if (!roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))) {
          throw new ForbiddenException("当前账号无权作废放弃补录已出借单据");
        }

        const header = await tx.outboundLoan.findUnique({
          where: { id },
          select: { id: true, entryMode: true, counterpartyKey: true }
        });
        if (!header) throw new NotFoundException("补录已出借记录不存在");
        if (header.entryMode !== "backfill") {
          throw new ConflictException("该单据不是补录已出借记录");
        }

        await acquireContributorLock(tx, header.counterpartyKey);
        await tx.$queryRaw(
          Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
        );

        const existing = await tx.outboundLoan.findUniqueOrThrow({ where: { id } });
        const nextStatus = sixStateReviewStateAfterAction(
          existing.status,
          "cancel",
          "只有草稿或已退回状态的补录记录可以作废放弃"
        );
        if (existing.createdByUserId !== actorId) {
          throw new ForbiddenException("仅原制单人可以作废放弃该补录记录");
        }
        if (existing.revision !== input.expectedRevision) {
          throw new ConflictException("单据版本已变化，请刷新后重试");
        }

        const cancelReason =
          existing.status === "draft"
            ? (optionalTrimmedText(input.cancelReason) ?? "制单人主动放弃草稿")
            : requiredTrimmedText(input.cancelReason, "请填写作废放弃原因");

        if (typeof tx.outboundLoanBackfillSourceAllocation?.deleteMany === "function") {
          await tx.outboundLoanBackfillSourceAllocation.deleteMany({
            where: { outboundLoanId: existing.id }
          });
        }

        await tx.outboundLoan.update({
          where: { id: existing.id },
          data: {
            status: nextStatus,
            cancelledAt: new Date(),
            cancelledByUserId: actorId,
            cancelReason
          }
        });

        await this.audit.record(tx, {
          actorUserId: actorId,
          action: "outbound_loan.backfill.cancel",
          businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
          businessId: existing.id,
          metadata: {
            code: existing.code,
            previousStatus: existing.status,
            revision: existing.revision,
            cancelReason
          }
        });

        const updated = await tx.outboundLoan.findUniqueOrThrow({
          where: { id: existing.id },
          include: LOAN_DETAIL_INCLUDE
        });
        const [contexts, rollingData, attachedBankFees] = await Promise.all([
          updated.accountId
            ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
            : Promise.resolve(new Map()),
          loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
          this.loadAttachedBankFeesByLoanRows(tx, [updated])
        ]);
        return this.formatLoanView(
          tx,
          updated,
          actorId,
          roles,
          contexts,
          rollingData,
          attachedBankFees
        );
      },
      { label: "outbound_loan.cancel_backfill", rethrowRawOnExhausted: true }
    );
  }

  async reverseBackfill(
    actorId: string,
    recordId: string,
    input: ReverseOutboundLoanBackfillDto
  ) {
    const id = requiredTrimmedText(recordId, "请提供有效的补录已出借单据编号");
    const idempotencyKey = requiredTrimmedText(input.idempotencyKey, "缺少冲销幂等凭据");
    const reason = requiredTrimmedText(input.reason, "请填写冲销原因");
    const confirmationPassword = input.confirmationPassword;
    const expectedRegistrationId = optionalTrimmedText(input.expectedRegistrationId);

    if (!confirmationPassword) {
      throw new BadRequestException("冲销作废必须输入本人当前密码二次确认");
    }

    const run = (onlyReplay: boolean) =>
      withSerializableRetry(
        this.prisma,
        async (tx) => {
          const roles = await this.activeRoles(tx, actorId);
          if (!roles.some((role) => OUTBOUND_LOAN_REVERSE_ROLES.includes(role))) {
            throw new ForbiddenException("仅公共现金在任保管人（综合部主管）或财务主管可以冲销补录已出借记录");
          }

          const replay = await tx.outboundLoan.findUnique({
            where: { reversalIdempotencyKey: idempotencyKey },
            include: LOAN_DETAIL_INCLUDE
          });
          if (replay) {
            if (
              replay.id !== id ||
              replay.reversedByUserId !== actorId ||
              replay.reversalReason !== reason
            ) {
              throw new ConflictException("同一冲销凭据不能用于不同的冲销操作");
            }
            const [contexts, rollingData, attachedBankFees] = await Promise.all([
              replay.accountId
                ? this.loadAccountReversalContexts(tx, [replay.accountId], actorId, roles)
                : Promise.resolve(new Map()),
              loadAllOutboundLoanRollingData(tx, {
                filterCounterpartyKey: replay.counterpartyKey
              }),
              this.loadAttachedBankFeesByLoanRows(tx, [replay])
            ]);
            return this.formatLoanView(
              tx,
              replay,
              actorId,
              roles,
              contexts,
              rollingData,
              attachedBankFees
            );
          }
          if (onlyReplay) {
            throw new ConflictException("冲销状态已变化，请刷新核对");
          }

          const header = await tx.outboundLoan.findUnique({
            where: { id },
            select: { id: true, entryMode: true, counterpartyKey: true, accountId: true }
          });
          if (!header) throw new NotFoundException("补录已出借记录不存在");
          if (header.entryMode !== "backfill") {
            throw new ConflictException("该单据不是补录已出借记录");
          }

          // Fixed lock order: #1 counterparty -> #2 OutboundLoan -> #3 RegisteredFundAccount
          await acquireContributorLock(tx, header.counterpartyKey);
          await tx.$queryRaw(
            Prisma.sql`SELECT id FROM public."OutboundLoan" WHERE id = ${id} FOR UPDATE`
          );
          if (header.accountId) {
            await lockFundAccountsInOrder(tx, [header.accountId]);
          }

          const existing = await tx.outboundLoan.findUniqueOrThrow({
            where: { id },
            include: {
              ...LOAN_DETAIL_INCLUDE,
              registration: { select: { id: true, version: true } },
              backfillAllocations: { select: { sourceBatchId: true, amountYuan: true } }
            }
          });
          if (existing.reversedAt !== null) {
            throw new ConflictException("该笔补录已出借记录已冲销，请勿重复操作");
          }
          const nextStatus = sixStateReviewStateAfterAction(existing.status, "reverse", (state) =>
            state === "reversed"
              ? "该笔补录已出借记录已冲销，请勿重复操作"
              : "只有已生效状态的补录已出借记录可以冲销作废"
          );

          const fundingChannel = existing.fundingChannel as OutboundLoanFundingChannel;
          const isCustodian =
            fundingChannel === "public_cash" &&
            resolvePublicCashCustodianFlag(
              roles,
              existing.account?.publicCashCustody?.currentCustodianId,
              actorId,
              false
            );
          assertOutboundLoanReversalAuthority({
            channel: fundingChannel,
            roles,
            isCustodian,
            label: "补录已出借"
          });

          await this.auth.confirmPassword(actorId, confirmationPassword, tx);

          await this.assertOutboundOriginReversible(tx, {
            originKind: "backfill_loan",
            outboundLoanId: existing.id,
            outboundLoanDisbursementId: null,
            counterpartyKey: existing.counterpartyKey,
            originAmountYuan: existing.amountYuan.toFixed(4),
            label: "补录已出借记录"
          });

          // Per spec 3.2: if only offset by rolling repayments, allow reversal & auto re-project!
          const reversedAt = new Date();
          let reversalRegistrationId: string | null = null;

          if (existing.openingTreatment === "post_opening_deduct") {
            if (!expectedRegistrationId) {
              throw new BadRequestException("冲销核对后扣减余额补录必须核对最新余额登记版本");
            }
            if (!existing.accountId || !existing.registration) {
              throw new ConflictException("该笔扣余额补录缺少原始资金登记凭证，不可冲销");
            }

            const reversal = await this.createPostOpeningDeductReversalRegistration(tx, {
              accountId: existing.accountId,
              expectedRegistrationId,
              originRegistrationVersion: existing.registration.version,
              allocations: existing.backfillAllocations.map((a) => ({
                sourceBatchId: a.sourceBatchId,
                amountYuan: a.amountYuan.toFixed(4)
              })),
              amountYuan: existing.amountYuan.toFixed(4),
              code: existing.code,
              recordId: existing.id,
              reason,
              actorId,
              reversedAt,
              idempotencyKey: `outbound-loan-backfill-rev:${idempotencyKey}`,
              reconciliationNote: `冲销补录已出借（${existing.code}）`
            });
            reversalRegistrationId = reversal.reversalRegistrationId;
          }

          await tx.outboundLoan.update({
            where: { id: existing.id },
            data: {
              status: nextStatus,
              reversedAt,
              reversedByUserId: actorId,
              reversalReason: reason,
              reversalRegistrationId,
              reversalIdempotencyKey: idempotencyKey
            }
          });

          if (existing.openingTreatment === "post_opening_deduct") {
            await this.enforceBackfillReversalConstraints(tx);
          }

          let reversedBankFeeId: string | null = null;
          if (this.bankFees && existing.fundingChannel === "company") {
            const feeRev = await this.bankFees.reverseAttachedInTransaction(tx, {
              actorId,
              sourceBusinessType: "outbound_loan_backfill",
              sourceBusinessId: existing.id,
              expectedRegistrationId: reversalRegistrationId,
              reason: `随原单冲销补录已出借（${existing.code}）：${reason}`,
              idempotencyKey: `outbound-loan-backfill-fee-rev:${idempotencyKey}`,
              skipIfAlreadyReversed: true,
              now: reversedAt
            });
            reversedBankFeeId = feeRev?.id ?? null;
          }

          await this.audit.record(tx, {
            actorUserId: actorId,
            action: "outbound_loan.backfill.reverse",
            businessType: OUTBOUND_LOAN_BUSINESS_TYPE,
            businessId: existing.id,
            metadata: {
              code: existing.code,
              counterpartyKey: existing.counterpartyKey,
              reason,
              reversalRegistrationId,
              reversedBankFeeId
            }
          });

          const updated = await tx.outboundLoan.findUniqueOrThrow({
            where: { id: existing.id },
            include: LOAN_DETAIL_INCLUDE
          });
          const [contexts, rollingData, attachedBankFees] = await Promise.all([
            updated.accountId
              ? this.loadAccountReversalContexts(tx, [updated.accountId], actorId, roles)
              : Promise.resolve(new Map()),
            loadAllOutboundLoanRollingData(tx, { filterCounterpartyKey: updated.counterpartyKey }),
            this.loadAttachedBankFeesByLoanRows(tx, [updated])
          ]);
          return this.formatLoanView(
            tx,
            updated,
            actorId,
            roles,
            contexts,
            rollingData,
            attachedBankFees
          );
        },
        { label: "outbound_loan.reverse_backfill", rethrowRawOnExhausted: true }
      );

    try {
      return await run(false);
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
        return run(true);
      }
      throw error;
    }
  }

  // ===========================================================================
  // Internal Helpers: Roles, Locks, Balance Deductions & Reversals, Formatting
  // ===========================================================================

  private async activeRoles(tx: Tx, actorId: string): Promise<RoleKey[]> {
    return currentFundCompanyRoles(tx, actorId);
  }

  private async managedProjectIds(tx: Tx, actorId: string): Promise<string[]> {
    const user = await tx.user.findUnique({
      where: { id: actorId },
      select: { isActive: true }
    });
    if (!user?.isActive) return [];

    const projectIdSet = new Set<string>();
    const pmPositions = await tx.position.findMany({
      where: { key: "project_manager" },
      select: { id: true }
    });
    if (pmPositions.length) {
      const assignments = await tx.userPosition.findMany({
        where: {
          userId: actorId,
          projectId: { not: null },
          positionId: { in: pmPositions.map((p) => p.id) }
        },
        select: { projectId: true }
      });
      for (const a of assignments) {
        if (a.projectId) projectIdSet.add(a.projectId);
      }
    }
    if (typeof tx.projectMember?.findMany === "function") {
      const members = await tx.projectMember.findMany({
        where: { userId: actorId, positionKey: "project_manager" },
        select: { projectId: true }
      });
      for (const m of members) {
        if (m.projectId) projectIdSet.add(m.projectId);
      }
    }
    return [...projectIdSet];
  }

  private async assertCanInitiateApprovalLoan(
    tx: Tx,
    actorId: string,
    roles: readonly RoleKey[],
    projectId: string | null
  ): Promise<void> {
    if (roles.some((role) => OUTBOUND_LOAN_APPLY_GLOBAL_ROLES.includes(role))) {
      return;
    }
    const managedProjects = await this.managedProjectIds(tx, actorId);
    if (managedProjects.length > 0) {
      if (!projectId) {
        throw new ForbiddenException("项目经理仅限发起关联本人负责项目的对外出借申请，不可发起公司层面无项目出借");
      }
      if (!managedProjects.includes(projectId)) {
        throw new ForbiddenException("项目经理仅限选择本人具有有效权限的项目发起对外出借申请");
      }
      return;
    }
    throw new ForbiddenException(
      "仅综合部主管、综合部人员、财务主管、出纳或对应项目经理可发起对外出借申请"
    );
  }

  private async assertCanReadLoan(
    tx: Tx,
    row: OutboundLoanWithDetail,
    actorId: string,
    roles: readonly RoleKey[],
    managedProjectIds: readonly string[]
  ): Promise<void> {
    if (
      !canReadDraftRecord({
        status: row.status,
        actorUserId: actorId,
        ownerUserIds: [row.createdByUserId]
      })
    ) {
      throw new ForbiddenException("当前账号无权查看他人对外出借草稿");
    }
    if (roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
      return;
    }
    if (row.entryMode === "approval") {
      if (row.createdByUserId === actorId) return;
      if (row.projectId && managedProjectIds.includes(row.projectId)) return;
      if (row.approvalInstance && Array.isArray(row.approvalInstance.frozenNodes)) {
        const nodes = row.approvalInstance.frozenNodes as unknown as FrozenApprovalNode[];
        for (let idx = 0; idx < nodes.length; idx += 1) {
          const identity = await resolveOutboundLoanReviewIdentity(
            tx,
            actorId,
            row.projectId,
            row.approvalInstance.id,
            idx,
            nodes[idx]!
          );
          if (identity) return;
        }
      }
    }
    throw new ForbiddenException("当前账号无权查看该对外出借单据");
  }

  private async delegatedApprovalLoanIds(tx: Tx, actorId: string): Promise<string[]> {
    const now = new Date();
    const mandates = await tx.approvalDelegation.findMany({
      where: {
        toUserId: actorId,
        enabled: true,
        startsAt: { lte: now },
        endsAt: { gt: now },
        actionKey: OUTBOUND_LOAN_REVIEW_ACTION,
        resourceType: OUTBOUND_LOAN_BUSINESS_TYPE
      },
      select: { resourceId: true }
    });
    const roundIds = [
      ...new Set(
        mandates
          .map((m) => m.resourceId?.split(":")[0])
          .filter((id): id is string => Boolean(id))
      )
    ];
    if (!roundIds.length) return [];
    const loans = await tx.outboundLoan.findMany({
      where: { approvalInstanceId: { in: roundIds } },
      select: { id: true }
    });
    return loans.map((l) => l.id);
  }

  private async loadAccountSnapshot(tx: Tx, accountId: string) {
    const [current, latest, pendingCorrection] = await Promise.all([
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "confirmed" },
        orderBy: { version: "desc" },
        include: { sources: { orderBy: { lineNo: "asc" } } }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId },
        orderBy: { version: "desc" },
        select: { version: true }
      }),
      tx.fundAccountBalanceRegistration.findFirst({
        where: { accountId, status: "pending_review" },
        select: { id: true }
      })
    ]);
    return {
      current,
      latestVersion: latest?.version ?? 0,
      hasPendingCorrection: Boolean(pendingCorrection)
    };
  }

  private async assertSourceAllocationsAvailable(
    tx: Tx,
    currentRegistration: RegistrationWithSources,
    amountYuan: string,
    allocations: readonly NormalizedOutboundLoanAllocationLine[]
  ): Promise<void> {
    const available = await availableRegisteredBalance(tx, currentRegistration);
    if (
      available.balanceYuan === null ||
      available.balanceYuan.lt(amountYuan) ||
      available.heldTransferAllocations.some((hold) => hold.candidateSourceIds.length !== 1)
    ) {
      throw new ConflictException("所选资金账户可用余额不足或存在未明确来源的在途转款");
    }

    for (const line of allocations) {
      const source = available.sources.find((s) => s.id === line.sourceBatchId);
      const isPendingLocked = available.pendingAllocations.some((p) =>
        p.candidateSourceIds.includes(line.sourceBatchId)
      );
      if (!source || isPendingLocked || source.amountYuan.lt(line.amountYuan)) {
        throw new ConflictException("所选资金来源批次可用余额不足或存在待核对占用，请刷新后重选");
      }
    }
  }

  private async createPostOpeningDeductionRegistration(
    tx: Tx,
    params: {
      recordId: string;
      code: string;
      accountId: string;
      currentRegistration: RegistrationWithSources;
      latestVersion: number;
      amountYuan: string;
      allocations: readonly NormalizedOutboundLoanAllocationLine[];
      evidenceReference: string;
      reason: string;
      reconciliationNote: string;
      actorId: string;
      now: Date;
      idempotencyKey: string;
      sourceBatchIdMap?: Map<string, string>;
    }
  ): Promise<{ registrationId: string }> {
    // Bump RegisteredFundAccount.writeRevision so xmin matches txid_current() for predecessor trigger
    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });

    const nextBalanceYuan = new RegisteredBalanceDecimal(
      params.currentRegistration.balanceYuan!.toFixed(4)
    ).minus(params.amountYuan);
    if (nextBalanceYuan.lt(0)) {
      throw new ConflictException("资金账户当前余额不足，无法扣减出借金额");
    }

    const registrationId = randomUUID();
    await tx.fundAccountBalanceRegistration.create({
      data: {
        id: registrationId,
        accountId: params.accountId,
        previousRegistrationId: params.currentRegistration.id,
        version: params.latestVersion + 1,
        kind: "outbound_loan_disbursement",
        status: "confirmed",
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: params.currentRegistration.coveredExecutionIds,
        asOfDate: params.currentRegistration.asOfDate,
        evidenceReference: params.evidenceReference,
        reconciliationNote: params.reconciliationNote,
        reason: params.reason,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: sha256Hex({
          kind: "outbound_loan_disbursement",
          recordId: params.recordId,
          code: params.code,
          accountId: params.accountId,
          previousRegistrationId: params.currentRegistration.id,
          amountYuan: params.amountYuan,
          allocations: params.allocations
        }),
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.now
      }
    });

    const debits = new Map(params.allocations.map((line) => [line.sourceBatchId, line.amountYuan]));
    await tx.fundAccountSourceBatch.createMany({
      data: params.currentRegistration.sources.map((source) => {
        const nextBatchId = randomUUID();
        params.sourceBatchIdMap?.set(source.id, nextBatchId);
        return {
          id: nextBatchId,
          registrationId,
          lineNo: source.lineNo,
          previousSourceBatchId: source.id,
          sourceStatus: source.sourceStatus,
          sourceName: source.sourceName,
          projectStatus: source.projectStatus,
          projectId: source.projectId,
          amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).minus(
            debits.get(source.id) ?? "0"
          )
        };
      })
    });

    return { registrationId };
  }

  private async createPostOpeningDeductReversalRegistration(
    tx: Tx,
    params: {
      accountId: string;
      expectedRegistrationId: string;
      originRegistrationVersion: number;
      allocations: readonly NormalizedOutboundLoanAllocationLine[];
      amountYuan: string;
      code: string;
      recordId: string;
      reason: string;
      actorId: string;
      reversedAt: Date;
      idempotencyKey: string;
      reconciliationNote: string;
    }
  ): Promise<{ reversalRegistrationId: string }> {
    const [snapshot, allBatches, maxConfirmedCorrection] = await Promise.all([
      this.loadAccountSnapshot(tx, params.accountId),
      tx.fundAccountSourceBatch.findMany({
        where: { registration: { accountId: params.accountId } },
        select: { id: true, previousSourceBatchId: true }
      }),
      tx.fundAccountBalanceRegistration.aggregate({
        where: { accountId: params.accountId, status: "confirmed", kind: "correction" },
        _max: { version: true }
      })
    ]);

    if (!snapshot.current || snapshot.current.id !== params.expectedRegistrationId) {
      throw new ConflictException("资金账户余额登记版本已变化，请刷新后重新确认冲销");
    }

    const available =
      snapshot.current.balanceYuan !== null
        ? await availableRegisteredBalance(tx, snapshot.current)
        : null;

    const evalResult = evaluatePostOpeningOutboundLoanDeductReversal({
      currentConfirmed: snapshot.current,
      available,
      pendingReview: snapshot.hasPendingCorrection,
      lineageBatches: allBatches,
      originRegistrationVersion: params.originRegistrationVersion,
      maxConfirmedCorrectionVersion: maxConfirmedCorrection._max.version ?? null,
      allocations: params.allocations
    });
    if (!evalResult.reversible) {
      throw new ConflictException(evalResult.blockedReason);
    }

    await tx.registeredFundAccount.update({
      where: { id: params.accountId },
      data: { writeRevision: { increment: 1 } }
    });

    const current = snapshot.current;
    const nextBalanceYuan = new RegisteredBalanceDecimal(
      current.balanceYuan!.toFixed(4)
    ).plus(params.amountYuan);
    const reversalRegistrationId = randomUUID();

    await tx.fundAccountBalanceRegistration.create({
      data: {
        id: reversalRegistrationId,
        accountId: params.accountId,
        previousRegistrationId: current.id,
        version: snapshot.latestVersion + 1,
        kind: "outbound_loan_disbursement_reversal",
        status: "confirmed",
        balanceYuan: nextBalanceYuan,
        coveredExecutionIds: current.coveredExecutionIds,
        asOfDate: current.asOfDate,
        evidenceReference: `冲销 ${params.code}：${params.reason}`,
        reconciliationNote: params.reconciliationNote,
        reason: `对外出借冲销回补（${params.code}）：${params.reason}`,
        idempotencyKey: params.idempotencyKey,
        payloadFingerprint: sha256Hex({
          kind: "outbound_loan_disbursement_reversal",
          recordId: params.recordId,
          accountId: params.accountId,
          previousRegistrationId: current.id,
          amountYuan: params.amountYuan,
          reason: params.reason,
          idempotencyKey: params.idempotencyKey
        }),
        createdByUserId: params.actorId,
        confirmedByUserId: params.actorId,
        confirmedAt: params.reversedAt
      }
    });

    await tx.fundAccountSourceBatch.createMany({
      data: current.sources.map((source) => ({
        registrationId: reversalRegistrationId,
        lineNo: source.lineNo,
        previousSourceBatchId: source.id,
        sourceStatus: source.sourceStatus,
        sourceName: source.sourceName,
        projectStatus: source.projectStatus,
        projectId: source.projectId,
        amountYuan: new RegisteredBalanceDecimal(source.amountYuan.toFixed(4)).plus(
          evalResult.restoreCreditsByBatchId.get(source.id) ?? "0"
        )
      }))
    });

    return { reversalRegistrationId };
  }

  private async enforceDisbursementDeductConstraints(tx: Tx, hasBalanceRegistration: boolean) {
    if (typeof tx.$executeRaw !== "function") return;
    if (hasBalanceRegistration) {
      await tx.$executeRaw(Prisma.sql`
        SET CONSTRAINTS
          public."FundAccountBalanceReg_outbound_loan_disb",
          public."OutboundLoanDisbursement_deduct_check",
          public."OutboundLoanDisbAlloc_deduct_check",
          public."OutboundLoan_disb_cap_check",
          public."OutboundLoanDisbursement_cap_check"
        IMMEDIATE
      `);
    } else {
      await tx.$executeRaw(Prisma.sql`
        SET CONSTRAINTS
          public."OutboundLoan_disb_cap_check",
          public."OutboundLoanDisbursement_cap_check"
        IMMEDIATE
      `);
    }
  }

  private async enforceDisbursementReversalConstraints(tx: Tx, hasBalanceRegistration: boolean) {
    if (typeof tx.$executeRaw !== "function") return;
    if (hasBalanceRegistration) {
      await tx.$executeRaw(Prisma.sql`
        SET CONSTRAINTS
          public."FundAccountBalanceReg_outbound_loan_disb_rev",
          public."OutboundLoanDisbursement_reversal_check",
          public."OutboundLoan_disb_cap_check",
          public."OutboundLoanDisbursement_cap_check"
        IMMEDIATE
      `);
    } else {
      await tx.$executeRaw(Prisma.sql`
        SET CONSTRAINTS
          public."OutboundLoan_disb_cap_check",
          public."OutboundLoanDisbursement_cap_check"
        IMMEDIATE
      `);
    }
  }

  private async enforceBackfillDeductConstraints(tx: Tx) {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_outbound_loan_disb",
        public."OutboundLoan_backfill_deduct_check",
        public."OutboundLoanBackfillAlloc_deduct_check"
      IMMEDIATE
    `);
  }

  private async enforceBackfillReversalConstraints(tx: Tx) {
    if (typeof tx.$executeRaw !== "function") return;
    await tx.$executeRaw(Prisma.sql`
      SET CONSTRAINTS
        public."FundAccountBalanceReg_outbound_loan_disb_rev",
        public."OutboundLoan_backfill_reversal_check"
      IMMEDIATE
    `);
  }

  private async loadAccountReversalContexts(
    tx: Tx,
    accountIds: readonly string[],
    actorId: string,
    roles: readonly RoleKey[]
  ): Promise<Map<string, AccountReversalContext>> {
    const uniqueIds = [...new Set(accountIds.filter(Boolean))];
    const map = new Map<string, AccountReversalContext>();
    if (!uniqueIds.length) return map;

    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: uniqueIds } },
      include: { publicCashCustody: { select: { currentCustodianId: true } } }
    });

    await Promise.all(
      accounts.map(async (account) => {
        const [snapshot, allBatches, maxCorrection] = await Promise.all([
          this.loadAccountSnapshot(tx, account.id),
          tx.fundAccountSourceBatch.findMany({
            where: { registration: { accountId: account.id } },
            select: { id: true, previousSourceBatchId: true }
          }),
          tx.fundAccountBalanceRegistration.aggregate({
            where: { accountId: account.id, status: "confirmed", kind: "correction" },
            _max: { version: true }
          })
        ]);
        const available =
          snapshot.current && snapshot.current.balanceYuan !== null
            ? await availableRegisteredBalance(tx, snapshot.current)
            : null;
        const isCustodian =
          account.kind === "public_cash" &&
          resolvePublicCashCustodianFlag(
            roles,
            account.publicCashCustody?.currentCustodianId,
            actorId,
            false
          );
        map.set(account.id, {
          currentConfirmed: snapshot.current,
          available,
          pendingReview: snapshot.hasPendingCorrection,
          maxConfirmedCorrectionVersion: maxCorrection._max.version ?? null,
          lineageBatches: allBatches,
          isCustodian
        });
      })
    );

    return map;
  }

  private async loadAttachedBankFeesByLoanRows(
    tx: Tx,
    rows: readonly OutboundLoanWithDetail[]
  ): Promise<
    Map<
      string,
      { id: string; code: string; status: string; amountCents: string; registrationId: string | null }
    >
  > {
    const result = new Map<
      string,
      { id: string; code: string; status: string; amountCents: string; registrationId: string | null }
    >();
    if (typeof tx.bankFeeRegistration?.findMany !== "function") return result;

    const backfillIds = rows.filter((r) => r.entryMode === "backfill").map((r) => r.id);
    const disbIds = rows.flatMap((r) => r.disbursements.map((d) => d.id));
    if (!backfillIds.length && !disbIds.length) return result;

    const fees = await tx.bankFeeRegistration.findMany({
      where: {
        OR: [
          ...(backfillIds.length
            ? [
                {
                  sourceBusinessType: "outbound_loan_backfill",
                  sourceBusinessId: { in: backfillIds }
                }
              ]
            : []),
          ...(disbIds.length
            ? [
                {
                  sourceBusinessType: "outbound_loan_disbursement",
                  sourceBusinessId: { in: disbIds }
                }
              ]
            : [])
        ]
      },
      select: {
        id: true,
        code: true,
        status: true,
        amountCents: true,
        registrationId: true,
        sourceBusinessType: true,
        sourceBusinessId: true
      }
    });

    for (const fee of fees) {
      if (!fee.sourceBusinessType || !fee.sourceBusinessId) continue;
      result.set(`${fee.sourceBusinessType}:${fee.sourceBusinessId}`, {
        id: fee.id,
        code: fee.code,
        status: fee.status,
        amountCents: fee.amountCents.toString(),
        registrationId: fee.registrationId
      });
    }
    return result;
  }

  private async loadRollingDataIfAuthorized(
    tx: Tx,
    roles: readonly RoleKey[],
    options?: { filterCounterpartyKey?: string }
  ): Promise<Awaited<ReturnType<typeof loadAllOutboundLoanRollingData>> | null> {
    if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
      return null;
    }
    return loadAllOutboundLoanRollingData(tx, options);
  }

  private async formatLoanView(
    tx: Tx,
    row: OutboundLoanWithDetail,
    actorId: string,
    roles: readonly RoleKey[],
    contextsByAccountId: Map<string, AccountReversalContext>,
    rollingData: Awaited<ReturnType<typeof loadAllOutboundLoanRollingData>> | null,
    attachedBankFees: Map<
      string,
      { id: string; code: string; status: string; amountCents: string; registrationId: string | null }
    >
  ) {
    const isGlobalLedgerReader = roles.some((role) =>
      OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role)
    );
    const ledger: OutboundLoanRollingLedger | undefined = isGlobalLedgerReader
      ? rollingData?.ledgersByCounterpartyKey.get(row.counterpartyKey)
      : undefined;
    const loanOrigins = isGlobalLedgerReader ? (rollingData?.originsByLoanId.get(row.id) ?? []) : [];
    const overdue =
      (isGlobalLedgerReader ? rollingData?.overdueByLoanId.get(row.id) : undefined) ?? {
        isOverdue: false,
        overdueDays: 0,
        expectedRepayOn: row.expectedRepayOn,
        asOfDate: chinaDateOnly(new Date()),
        remainingPrincipalYuan: "0.0000"
      };

    const approvalDuties: Array<{
      nodeIndex: number;
      roleKeys: RoleKey[];
      requiresSelfPassword: boolean;
    }> = [];
    if (
      row.entryMode === "approval" &&
      row.status === "approval_pending" &&
      row.approvalInstance &&
      (isParallelApprovalRound(row.approvalInstance.frozenNodes) ||
        isSerialApprovalRound(row.approvalInstance.frozenNodes))
    ) {
      const nodes = row.approvalInstance.frozenNodes as unknown as FrozenApprovalNode[];
      for (const index of activeApprovalNodeIndexes(nodes, row.approvalInstance.currentNodeIndex)) {
        const review = await resolveOutboundLoanReviewIdentity(
          tx,
          actorId,
          row.projectId,
          row.approvalInstance.id,
          index,
          nodes[index]!
        );
        if (
          review &&
          (row.createdByUserId !== actorId ||
            (!review.identity.viaAssignment && review.identity.representedUserId === actorId))
        ) {
          approvalDuties.push({
            nodeIndex: index,
            roleKeys: [review.identity.approvedRoleKey],
            requiresSelfPassword: row.createdByUserId === actorId
          });
        }
      }
    }

    const disbursementIds = row.disbursements.map((d) => d.id);
    const [activeOffsetSlices, activeWriteOffs] = await Promise.all([
      typeof tx.paymentExecutionOutboundLoanOffsetSlice?.findMany === "function"
        ? tx.paymentExecutionOutboundLoanOffsetSlice.findMany({
            where: {
              OR: [
                { originKind: "backfill_loan", outboundLoanId: row.id },
                ...(disbursementIds.length
                  ? [{ originKind: "approved_disbursement", outboundLoanDisbursementId: { in: disbursementIds } }]
                  : [])
              ],
              offset: { status: "confirmed", reversedAt: null }
            },
            select: {
              originKind: true,
              outboundLoanId: true,
              outboundLoanDisbursementId: true,
              offset: { select: { code: true } }
            }
          })
        : Promise.resolve([]),
      typeof tx.outboundLoanWriteOff?.findMany === "function"
        ? tx.outboundLoanWriteOff.findMany({
            where: {
              OR: [
                { originKind: "backfill_loan", outboundLoanId: row.id },
                ...(disbursementIds.length
                  ? [{ originKind: "approved_disbursement", outboundLoanDisbursementId: { in: disbursementIds } }]
                  : [])
              ],
              status: { in: ["approval_pending", "approved"] }
            },
            select: {
              originKind: true,
              outboundLoanId: true,
              outboundLoanDisbursementId: true,
              code: true,
              status: true
            }
          })
        : Promise.resolve([])
    ]);
    const offsetCodeByOriginKey = new Map<string, string>();
    for (const slice of activeOffsetSlices) {
      const key =
        slice.originKind === "approved_disbursement" && slice.outboundLoanDisbursementId
          ? `disb:${slice.outboundLoanDisbursementId}`
          : `backfill:${slice.outboundLoanId}`;
      if (!offsetCodeByOriginKey.has(key)) {
        offsetCodeByOriginKey.set(key, slice.offset.code);
      }
    }
    const writeOffByOriginKey = new Map<string, { code: string; status: string }>();
    for (const wo of activeWriteOffs) {
      const key =
        wo.originKind === "approved_disbursement" && wo.outboundLoanDisbursementId
          ? `disb:${wo.outboundLoanDisbursementId}`
          : `backfill:${wo.outboundLoanId}`;
      if (!writeOffByOriginKey.has(key)) {
        writeOffByOriginKey.set(key, { code: wo.code, status: wo.status });
      }
    }

    const isFinanceDirector = roles.includes("finance_director");
    let canReverseBackfill = false;
    let backfillReversalBlockedReason: string | null = null;

    if (row.entryMode === "backfill" && canSixStateReviewTransition(row.status, "reverse")) {
      const channel = row.fundingChannel as OutboundLoanFundingChannel;
      const ctx = row.accountId ? contextsByAccountId.get(row.accountId) : undefined;
      const isCustodian = ctx?.isCustodian ?? false;
      if (canActorReverseOutboundLoanRecord({ channel, roles, isCustodian })) {
        const backfillKey = `backfill:${row.id}`;
        const offsetCode = offsetCodeByOriginKey.get(backfillKey);
        const activeWo = writeOffByOriginKey.get(backfillKey);
        if (offsetCode) {
          canReverseBackfill = false;
          backfillReversalBlockedReason = `该出借补录已被生效合同实付抵扣（单号 ${offsetCode}）占用，暂不可直接冲销`;
        } else if (activeWo) {
          canReverseBackfill = false;
          backfillReversalBlockedReason =
            activeWo.status === "approval_pending"
              ? `该出借补录存在审批中的坏账核销申请（单号 ${activeWo.code}），暂不可直接冲销`
              : `该出借补录已完成坏账核销（单号 ${activeWo.code}），不可冲销`;
        } else if (row.openingTreatment === "post_opening_deduct") {
          const evalResult = evaluatePostOpeningOutboundLoanDeductReversal({
            currentConfirmed: ctx?.currentConfirmed ?? null,
            available: ctx?.available ?? null,
            pendingReview: ctx?.pendingReview ?? true,
            lineageBatches: ctx?.lineageBatches ?? [],
            originRegistrationVersion: row.registration?.version ?? null,
            maxConfirmedCorrectionVersion: ctx?.maxConfirmedCorrectionVersion ?? null,
            allocations: row.backfillAllocations.map((a) => ({
              sourceBatchId: a.sourceBatchId,
              amountYuan: a.amountYuan.toFixed(4)
            }))
          });
          canReverseBackfill = evalResult.reversible;
          backfillReversalBlockedReason = evalResult.blockedReason;
        } else {
          canReverseBackfill = true;
        }
      }
    }

    const disbursements = row.disbursements.map((disb) => {
      const ctx = contextsByAccountId.get(disb.accountId);
      const channel = disb.fundingChannel as OutboundLoanFundingChannel;
      let canReverse = false;
      let reversalBlockedReason: string | null = null;
      if (
        disb.status === "confirmed" &&
        row.closedShortAt == null &&
        !(row.voidedRemainingYuan ?? new Prisma.Decimal(0)).gt(0) &&
        canActorReverseOutboundLoanRecord({
          channel,
          roles,
          isCustodian: ctx?.isCustodian ?? false
        })
      ) {
        const disbKey = `disb:${disb.id}`;
        const offsetCode = offsetCodeByOriginKey.get(disbKey);
        const activeWo = writeOffByOriginKey.get(disbKey);
        if (offsetCode) {
          canReverse = false;
          reversalBlockedReason = `该出借放款已被生效合同实付抵扣（单号 ${offsetCode}）占用，暂不可直接冲销`;
        } else if (activeWo) {
          canReverse = false;
          reversalBlockedReason =
            activeWo.status === "approval_pending"
              ? `该出借放款存在审批中的坏账核销申请（单号 ${activeWo.code}），暂不可直接冲销`
              : `该出借放款已完成坏账核销（单号 ${activeWo.code}），不可冲销`;
        } else if (disb.openingTreatment === "post_opening_deduct") {
          const evalResult = evaluatePostOpeningOutboundLoanDeductReversal({
            currentConfirmed: ctx?.currentConfirmed ?? null,
            available: ctx?.available ?? null,
            pendingReview: ctx?.pendingReview ?? true,
            lineageBatches: ctx?.lineageBatches ?? [],
            originRegistrationVersion: disb.registration?.version ?? null,
            maxConfirmedCorrectionVersion: ctx?.maxConfirmedCorrectionVersion ?? null,
            allocations: disb.sourceAllocations.map((a) => ({
              sourceBatchId: a.sourceBatchId,
              amountYuan: a.amountYuan.toFixed(4)
            }))
          });
          canReverse = evalResult.reversible;
          reversalBlockedReason = evalResult.blockedReason;
        } else {
          canReverse = true;
        }
      }

      return {
        id: disb.id,
        code: disb.code,
        status: disb.status,
        fundingChannel: disb.fundingChannel,
        fundingChannelLabel:
          OUTBOUND_LOAN_CHANNEL_LABELS[channel] ?? disb.fundingChannel,
        openingTreatment: disb.openingTreatment,
        openingTreatmentLabel:
          OUTBOUND_LOAN_DEDUCT_TREATMENT_LABELS[
            disb.openingTreatment as OutboundLoanDeductOpeningTreatment
          ] ?? disb.openingTreatment,
        anchorAsOfDate: disb.anchorAsOfDate,
        accountId: disb.accountId,
        scopeKey: disb.scopeKey,
        accountNameSnapshot: disb.accountNameSnapshot,
        companyEntityId: disb.companyEntityId,
        amountYuan: disb.amountYuan.toFixed(4),
        paidOn: disb.paidOn,
        paymentMethod: disb.paymentMethod,
        directorProxyReason: disb.directorProxyReason,
        evidenceReference: disb.evidenceReference,
        voucherFile: disb.voucherFile,
        voucherUploadedAt: disb.voucherUploadedAt,
        note: disb.note,
        registrationId: disb.registrationId,
        reversalRegistrationId: disb.reversalRegistrationId,
        executedBy: disb.executedBy,
        executedAt: disb.executedAt,
        reversedAt: disb.reversedAt,
        reversedBy: disb.reversedBy,
        reversalReason: disb.reversalReason,
        sourceAllocations: disb.sourceAllocations.map((a) => ({
          id: a.id,
          sourceBatchId: a.sourceBatchId,
          amountYuan: a.amountYuan.toFixed(4),
          sourceBatch: a.sourceBatch
        })),
        attachedBankFee: attachedBankFees.get(`outbound_loan_disbursement:${disb.id}`) ?? null,
        canAttachVoucher:
          disb.status === "confirmed" &&
          !disb.voucherFileId &&
          roles.some((r) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(r)),
        canReverse,
        reversalBlockedReason,
        currentAccountRegistrationId: ctx?.currentConfirmed?.id ?? null
      };
    });

    const canWithdrawApproval =
      row.entryMode === "approval" &&
      row.status === "approval_pending" &&
      row.createdByUserId === actorId &&
      Boolean(
        row.approvalInstance &&
          ["in_progress", "approval_pending"].includes(row.approvalInstance.status)
      )
        ? await canWithdrawApprovalInstanceBeforeFirstApproval(tx, row.approvalInstance)
        : false;

    const voidedRemainingDecimal = row.voidedRemainingYuan ?? new Prisma.Decimal(0);
    const remainingToDisburseYuan =
      row.entryMode === "approval"
        ? new RegisteredBalanceDecimal(row.amountYuan.toFixed(4))
            .minus(row.disbursedYuan.toFixed(4))
            .minus(voidedRemainingDecimal.toFixed(4))
            .toFixed(4)
        : "0.0000";

    let canDownloadEvidenceFile = false;
    if (row.evidenceFile) {
      if (row.status === "draft" || row.status === "abandoned") {
        canDownloadEvidenceFile = row.createdByUserId === actorId;
      } else if (row.createdByUserId === actorId || isGlobalLedgerReader) {
        canDownloadEvidenceFile = true;
      } else if (row.entryMode === "approval") {
        if (approvalDuties.length > 0) {
          canDownloadEvidenceFile = true;
        } else if (row.projectId && (await this.managedProjectIds(tx, actorId)).includes(row.projectId)) {
          canDownloadEvidenceFile = true;
        } else if (row.approvalInstance) {
          if (row.approvalInstance.applicantUserId === actorId) {
            canDownloadEvidenceFile = true;
          } else if (typeof tx.approvalActionLog?.findFirst === "function") {
            const participated = await tx.approvalActionLog.findFirst({
              where: {
                approvalInstanceId: row.approvalInstance.id,
                OR: [{ actorUserId: actorId }, { representedUserId: actorId }],
                action: {
                  in: [
                    "approve",
                    "reject",
                    "reject_previous",
                    "return_to_previous",
                    "return_to_applicant",
                    "transfer",
                    "delegate"
                  ]
                }
              },
              select: { id: true }
            });
            if (participated) canDownloadEvidenceFile = true;
          }
          if (
            !canDownloadEvidenceFile &&
            ["in_progress", "approval_pending"].includes(row.approvalInstance.status) &&
            Array.isArray(row.approvalInstance.frozenNodes)
          ) {
            const nodes = row.approvalInstance.frozenNodes as unknown as FrozenApprovalNode[];
            const startIdx = isParallelApprovalRound(nodes)
              ? 0
              : Math.max(0, row.approvalInstance.currentNodeIndex);
            for (let idx = startIdx; idx < nodes.length; idx += 1) {
              const node = nodes[idx];
              if (!node || node.skipped === true) continue;
              const match = await resolveOutboundLoanReviewIdentity(
                tx,
                actorId,
                row.projectId,
                row.approvalInstance.id,
                idx,
                { ...node, approvedRoleKeys: [] }
              );
              if (match) {
                canDownloadEvidenceFile = true;
                break;
              }
            }
          }
        }
      }
    }

    return {
      id: row.id,
      code: row.code,
      entryMode: row.entryMode,
      status: row.status,
      statusLabel: OUTBOUND_LOAN_STATUS_LABELS[row.status as OutboundLoanStatus] ?? row.status,
      revision: row.revision,
      counterpartyKey: row.counterpartyKey,
      borrowerKind: row.borrowerKind,
      borrowerNameSnapshot: row.borrowerNameSnapshot,
      borrowerBusinessPartyId: row.borrowerBusinessPartyId,
      borrowerUserId: row.borrowerUserId,
      projectId: row.projectId,
      projectNameSnapshot: row.projectNameSnapshot,
      amountYuan: row.amountYuan.toFixed(4),
      disbursedYuan: row.disbursedYuan.toFixed(4),
      voidedRemainingYuan: voidedRemainingDecimal.toFixed(4),
      closedShortAt: row.closedShortAt ?? null,
      closedShortReason: row.closedShortReason ?? null,
      remainingToDisburseYuan,
      expectedRepayOn: row.expectedRepayOn,
      preferredFundingChannel: row.preferredFundingChannel,
      reason: row.reason,
      interestNote: row.interestNote,
      note: row.note,
      evidenceFile: row.evidenceFile ? { ...row.evidenceFile, canDownload: canDownloadEvidenceFile } : null,
      approvalInstanceId: row.approvalInstanceId,
      approvedAt: row.approvedAt,
      rejectedAt: row.rejectedAt,
      withdrawnAt: row.withdrawnAt,
      disbursedOn: row.disbursedOn,
      fundingChannel: row.fundingChannel,
      fundingChannelLabel: row.fundingChannel
        ? (OUTBOUND_LOAN_CHANNEL_LABELS[row.fundingChannel as OutboundLoanFundingChannel] ??
          row.fundingChannel)
        : null,
      openingTreatment: row.openingTreatment,
      openingTreatmentLabel: row.openingTreatment
        ? (OUTBOUND_LOAN_DEDUCT_TREATMENT_LABELS[
            row.openingTreatment as OutboundLoanDeductOpeningTreatment
          ] ?? row.openingTreatment)
        : null,
      anchorAsOfDate: row.anchorAsOfDate,
      accountId: row.accountId,
      scopeKey: row.scopeKey,
      accountNameSnapshot: row.accountNameSnapshot,
      companyEntityId: row.companyEntityId,
      externalChannelLabel: row.externalChannelLabel,
      evidenceReference: row.evidenceReference,
      registrationId: row.registrationId,
      reversalRegistrationId: row.reversalRegistrationId,
      createdBy: row.createdBy,
      confirmedAt: row.confirmedAt,
      confirmedBy: row.confirmedBy,
      reviewNote: row.reviewNote,
      returnedAt: row.returnedAt,
      returnedBy: row.returnedBy,
      returnReason: row.returnReason,
      cancelledAt: row.cancelledAt,
      cancelledBy: row.cancelledBy,
      cancelReason: row.cancelReason,
      reversedAt: row.reversedAt,
      reversedBy: row.reversedBy,
      reversalReason: row.reversalReason,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
      backfillAllocations: row.backfillAllocations.map((a) => ({
        id: a.id,
        sourceBatchId: a.sourceBatchId,
        amountYuan: a.amountYuan.toFixed(4),
        sourceBatch: a.sourceBatch
      })),
      attachedBankFee:
        row.entryMode === "backfill"
          ? (attachedBankFees.get(`outbound_loan_backfill:${row.id}`) ?? null)
          : null,
      disbursements,
      origins: loanOrigins,
      overdue,
      borrowerRollingSummary: isGlobalLedgerReader ? (ledger?.summary ?? null) : null,
      approvalDuties,
      canApprove: approvalDuties.length > 0,
      canWithdraw: canWithdrawApproval,
      canAttachEvidence:
        row.entryMode === "approval" &&
        !row.evidenceFileId &&
        [
          "approval_pending",
          "approved_pending_disbursement",
          "partially_disbursed",
          "disbursed"
        ].includes(row.status) &&
        (row.createdByUserId === actorId ||
          roles.some((role) => OUTBOUND_LOAN_BACKFILL_WRITE_ROLES.includes(role))),
      canEditDraft:
        row.entryMode === "approval" &&
        row.status === "draft" &&
        row.createdByUserId === actorId,
      canAbandonDraft:
        row.entryMode === "approval" &&
        row.status === "draft" &&
        row.createdByUserId === actorId,
      canResubmitApproval:
        row.entryMode === "approval" &&
        ["draft", "rejected", "withdrawn"].includes(row.status) &&
        row.createdByUserId === actorId,
      canDisburse:
        row.entryMode === "approval" &&
        ["approved_pending_disbursement", "partially_disbursed"].includes(row.status) &&
        roles.some((r) => OUTBOUND_LOAN_DISBURSE_ROLES.includes(r)),
      canVoidRemaining:
        row.entryMode === "approval" &&
        ["approved_pending_disbursement", "partially_disbursed"].includes(row.status) &&
        row.closedShortAt == null &&
        !voidedRemainingDecimal.gt(0) &&
        (row.preferredFundingChannel === "public_cash"
          ? roles.includes("comprehensive_director") || roles.includes("finance_director")
          : roles.includes("finance_staff") || roles.includes("finance_director")),
      canConfirmBackfill:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "confirm") &&
        isFinanceDirector,
      canReturnBackfill:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "return") &&
        isFinanceDirector,
      canWithdrawBackfill:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "withdraw") &&
        row.createdByUserId === actorId,
      canEditBackfillDraft:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "edit_draft") &&
        row.createdByUserId === actorId,
      canResubmitBackfill:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "resubmit") &&
        row.createdByUserId === actorId,
      canCancelBackfill:
        row.entryMode === "backfill" &&
        canSixStateReviewTransition(row.status, "cancel") &&
        row.createdByUserId === actorId,
      canReverseBackfill,
      backfillReversalBlockedReason,
      currentAccountRegistrationId: row.accountId
        ? (contextsByAccountId.get(row.accountId)?.currentConfirmed?.id ?? null)
        : null
    };
  }

  private async assertOutboundOriginReversible(
    tx: Tx,
    params: {
      originKind: "approved_disbursement" | "backfill_loan";
      outboundLoanId: string;
      outboundLoanDisbursementId: string | null;
      counterpartyKey: string;
      originAmountYuan: string;
      label: string;
    }
  ): Promise<void> {
    if (typeof tx.paymentExecutionOutboundLoanOffsetSlice?.findFirst === "function") {
      const activeSlice = await tx.paymentExecutionOutboundLoanOffsetSlice.findFirst({
        where: {
          originKind: params.originKind,
          ...(params.originKind === "approved_disbursement"
            ? { outboundLoanDisbursementId: params.outboundLoanDisbursementId! }
            : { outboundLoanId: params.outboundLoanId, outboundLoanDisbursementId: null }),
          offset: { status: "confirmed", reversedAt: null }
        },
        select: {
          id: true,
          offset: { select: { code: true } }
        }
      });
      if (activeSlice) {
        throw new ConflictException(
          `该${params.label}已被生效合同实付抵扣（单号 ${activeSlice.offset.code}）占用，请先对对应合同实付执行财务更正或冲销后再冲销本记录`
        );
      }
    }

    if (typeof tx.outboundLoanWriteOff?.findFirst === "function") {
      const activeWriteOff = await tx.outboundLoanWriteOff.findFirst({
        where: {
          originKind: params.originKind,
          ...(params.originKind === "approved_disbursement"
            ? { outboundLoanDisbursementId: params.outboundLoanDisbursementId! }
            : { outboundLoanId: params.outboundLoanId, outboundLoanDisbursementId: null }),
          status: { in: ["approval_pending", "approved"] }
        },
        select: { id: true, code: true, status: true }
      });
      if (activeWriteOff) {
        if (activeWriteOff.status === "approval_pending") {
          throw new ConflictException(
            `该${params.label}存在审批中的坏账核销申请（单号 ${activeWriteOff.code}），请先撤回或驳回该核销申请后再冲销本记录`
          );
        }
        throw new ConflictException(
          `该${params.label}已完成坏账核销（单号 ${activeWriteOff.code}），不可冲销原出借记录`
        );
      }
    }

    const rolling = await loadAllOutboundLoanRollingData(tx, {
      filterCounterpartyKey: params.counterpartyKey
    });
    const summary = rolling.ledgersByCounterpartyKey.get(params.counterpartyKey)?.summary;
    if (summary) {
      let pendingBilateralOffset = new RegisteredBalanceDecimal(0);
      if (typeof tx.loanBilateralOffsetRecord?.findMany === "function") {
        const pendingOffsets = await tx.loanBilateralOffsetRecord.findMany({
          where: {
            counterpartyKey: params.counterpartyKey,
            status: "pending_review",
            reversedAt: null
          },
          select: { status: true, reversedAt: true, amountYuan: true }
        });
        for (const item of pendingOffsets) {
          if (item.status === "pending_review" && !item.reversedAt) {
            pendingBilateralOffset = pendingBilateralOffset.plus(item.amountYuan.toFixed(4));
          }
        }
      }
      const bilateralOffset = new RegisteredBalanceDecimal(
        summary.totalConfirmedBilateralOffsetYuan
      ).plus(pendingBilateralOffset);
      const contractOffset = new RegisteredBalanceDecimal(
        summary.totalConfirmedContractOffsetYuan
      );
      const confirmedRepaid = new RegisteredBalanceDecimal(
        summary.totalConfirmedRepaymentYuan
      );
      const offsetReduction = bilateralOffset.plus(contractOffset);
      if (offsetReduction.gt(0)) {
        // Mirrors LoanBilateralOffset_cap_check DB invariant:
        // confirmed_repaid + confirmed_contract_offsets + bilateral_offsets <= outbound_principal - approved_write_offs
        const totalRequiredCoverage = offsetReduction.plus(confirmedRepaid);
        const remainingCollectibleAfter = new RegisteredBalanceDecimal(
          summary.totalCollectiblePrincipalYuan
        ).minus(params.originAmountYuan);
        if (remainingCollectibleAfter.lt(totalRequiredCoverage)) {
          throw new ConflictException(
            `该借款人存在已生效或待复核的双向显式互抵或合同实付抵扣，冲销本${params.label}后剩余可收回出借本金将不足以覆盖已收回本金与抵扣额合计，请先冲销对应收回、双向互抵或合同抵扣记录后再操作`
          );
        }
      }
    }
  }
}
