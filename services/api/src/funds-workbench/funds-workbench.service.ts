import { BadRequestException, Injectable, PayloadTooLargeException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  classifyContractPaymentForFundsWorkbench,
  computeExpensePayeeIdentity,
  resolveExpensePayeeName,
  type RoleKey
} from "@jiangkong/shared-domain";
import {
  buildPaymentSummaryTags,
  buildSummaryTags,
  cleanSummaryText,
  formatItemListSummary,
  summarizeExpenseClaimLines,
  summarizeSpotPaymentInvoiceTag
} from "../common/document-summary-metadata";
import { loadActiveApprovalSummaries, type ActiveApprovalSummary } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerMode,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import { MeService, type FundsPendingReadBudget } from "../me/me.service";
import { moneyCentsToApi } from "../money/decimal-money";
import { OperatingProjectionService } from "../operating-projection/operating-projection.service";
import { SPOT_PROCUREMENT_BUSINESS_TYPES } from "../spot-procurement/spot-procurement.constants";
import { executionHasActiveVoucher } from "../spot-procurement/spot-payment-voucher";
import { spotPaymentRefundOwnerId } from "../spot-procurement/spot-payment-refund-owner";
import { resolveCorrectionState } from "../payment/payment-correction.service";
import {
  canActorManagePaymentQueuePriority,
  loadActorGlobalRoleKeys,
  loadPaymentQueuePrioritiesMap,
  paymentQueuePriorityKey,
  paymentQueuePriorityRank
} from "../payment-queue-priority/payment-queue-priority.service";
import type {
  PaymentQueuePriorityBusinessType,
  PaymentQueuePriorityLevel
} from "../payment-queue-priority/payment-queue-priority.dto";

const FUNDS_WORKBENCH_READ_ROLES = new Set<RoleKey>([
  "finance_staff",
  "finance_director",
  "comprehensive_director",
  "chairman"
]);

const FUND_SOURCES = [
  "contract_payment",
  "spot_procurement_payment",
  "expense_reimbursement",
  "incidental_expense",
  "loan_disbursement"
] as const;

const FUND_VIEWS = ["all", "pending_action", "in_progress", "pending_funds", "partial_payment", "pending_refund", "pending_evidence", "completed"] as const;
const FUND_SORTS = [
  "createdAt:desc",
  "createdAt:asc",
  "updatedAt:desc",
  "updatedAt:asc",
  "amount:desc",
  "amount:asc",
  "priority:asc"
] as const;
const DATABASE_IN_BATCH_SIZE = 500;
const RESPONSE_BUDGET_BYTES = 8 * 1024 * 1024;
const FUND_QUERY_ROW_BUDGET = 10_000;
const NON_FORMAL_FUND_STATUSES = [
  "draft",
  "rejected",
  "abandoned",
  "invalidated",
  "voided"
] as const;

type FundSource = (typeof FUND_SOURCES)[number];
type FundView = (typeof FUND_VIEWS)[number];
type FundSort = (typeof FUND_SORTS)[number];

type FundRow = {
  id: string;
  code: string;
  source: FundSource;
  project: { id: string; code: string; name: string } | null;
  sourceDocument: string;
  reason: string;
  payeeName: string | null;
  payerName: string | null;
  handlerName: string | null;
  applicantName: string | null;
  requestedAmountCents: string;
  paidAmountCents: string | null;
  remainingAmountCents: string | null;
  status: string;
  statusLabel: string;
  pendingRefund: boolean;
  pendingEvidence: boolean;
  pendingMyAction: boolean;
  canRecordPayment: boolean;
  createdAt: string;
  updatedAt: string;
  paymentSubject?: string | null;
  originalDebtorCompanyId?: string | null;
  payeeIdentityKey?: string | null;
  effectivePayeeName?: string | null;
  applicantPhoneSnapshot?: string | null;
  payeeAccountNameSnapshot?: string | null;
  payeeBankNameSnapshot?: string | null;
  payeeBankAccountSnapshot?: string | null;
  paymentPlanId?: string | null;
  paymentPlanCode?: string | null;
  paymentPlanTitle?: string | null;
  plannedFundAccountLabel?: string | null;
  plannedPayerAccountNameSnapshot?: string | null;
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string;
  myApprovalTurnState?: "current" | "upcoming" | "none";
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
  summaryTags?: string[];
  purchaserName?: string | null;
  materialSummary?: string | null;
  invoiceSummary?: string | null;
  paymentPriority?: PaymentQueuePriorityLevel;
  paymentPriorityNote?: string | null;
  paymentPriorityUpdatedByName?: string | null;
  paymentPriorityUpdatedAt?: string | null;
  canSetPaymentPriority?: boolean;
  paymentPriorityBusinessType?: PaymentQueuePriorityBusinessType;
  voidedRemainingAmountCents?: string | null;
  closedShortReason?: string | null;
};

@Injectable()
export class FundsWorkbenchService {
  constructor(
    private readonly me: MeService,
    private readonly operatingProjection: OperatingProjectionService
  ) {}

  async list(actorUserId: string, input: { view?: string; source?: string; sort?: string }) {
    const view = this.view(input.view);
    const source = this.source(input.source);
    const sort = this.sort(input.sort);
    const snapshot = await this.operatingProjection.readFundsCompatibilitySnapshot(
        actorUserId,
        {},
        async (tx, visibleProjectIds, context) => {
          const queryBudget = new FundsQueryBudget();
          const fundsScope = await resolveFundsWorkbenchScopeInTransaction(
            tx,
            actorUserId,
            visibleProjectIds
          );
          const scopedProjectIds = fundsScope.scopedProjectIds;
          const canReadGlobalNullProject = fundsScope.canReadGlobalNullProject;
          const pendingBusinessIds = await this.me.getFundsPendingBusinessIdsInTransaction(
            tx,
            actorUserId,
            scopedProjectIds,
            context.readAt,
            queryBudget
          );
          const pendingContractPaymentIds = new Set(
            pendingBusinessIds.contractPaymentIds
          );
          const pendingSpotPaymentIds = new Set(
            pendingBusinessIds.spotPaymentIds
          );
          const pendingExpenseClaimIds = new Set(
            pendingBusinessIds.expenseClaimIds ?? []
          );
          const executionCapabilities = pendingBusinessIds.executionCapabilities ?? {
            isPublicCashCustodian: false,
            needsPublicCashCustodianSetup: false,
            hasGlobalFinanceStaff: false,
            financeStaffProjectIds: [],
            executableContractPaymentProjectIds: []
          };
          const narrowSpotPaymentIds = fundSourceEnabled(
            "spot_procurement_payment",
            source,
            view
          )
            ? await readNarrowSpotPaymentIds(
                tx,
                view,
                scopedProjectIds,
                queryBudget
              )
            : null;
          const databaseCounts = await countFundsViewsInTransaction(
            tx,
            scopedProjectIds,
            canReadGlobalNullProject,
            source,
            pendingContractPaymentIds,
            pendingSpotPaymentIds,
            pendingExpenseClaimIds,
            context.moneyComplete,
            context.sourceReferenceTotals,
            queryBudget
          );
          const status = fundStatusWhere(view);
          const payments = fundSourceEnabled("contract_payment", source, view) &&
              (view !== "pending_action" || pendingContractPaymentIds.size > 0)
              ? await collectFundsInBatches(scopedProjectIds, queryBudget, (ids, _index, remaining) => tx.paymentRequest.findMany({
              where: {
                projectId: { in: ids },
                ...(view === "completed"
                  ? {
                      OR: [
                        { status, remainingWithdrawnCents: null },
                        {
                          status: { in: ["approved_pending_payment", "partially_paid", "paid"] },
                          remainingWithdrawnCents: { not: null }
                        }
                      ]
                    }
                  : {
                      status,
                      ...(view === "pending_funds" || view === "partial_payment"
                        ? { remainingWithdrawnCents: null }
                        : {})
                    }),
                ...(view === "pending_action"
                  ? { id: { in: [...pendingContractPaymentIds] } }
                  : {})
              },
              select: {
                id: true, code: true, projectId: true, settlementId: true, contractId: true, contractVersionId: true,
                affiliateContractFactId: true, paymentPlanId: true, paymentMatter: true, sourceType: true, paymentSubjectType: true, status: true,
                requestedAmountCents: true, approvedAmountCents: true, paidAmountCents: true, remainingWithdrawnCents: true, remainingVoidedAt: true, remainingVoidReason: true, createdAt: true, updatedAt: true
              },
              take: remaining + 1
            }))
              : [];
          const rawSpotPayments = fundSourceEnabled("spot_procurement_payment", source, view) &&
              (view !== "pending_action" || pendingSpotPaymentIds.size > 0) &&
              (narrowSpotPaymentIds === null || narrowSpotPaymentIds.paymentIds.size > 0)
              ? await collectFundsInBatches(scopedProjectIds, queryBudget, (ids, _index, remaining) => tx.spotProcurementPayment.findMany({
              where: {
                projectId: { in: ids },
                invalidatedAt: null,
                status,
                ...(view === "pending_action"
                  ? { id: { in: [...pendingSpotPaymentIds] } }
                  : narrowSpotPaymentIds
                    ? { id: { in: [...narrowSpotPaymentIds.paymentIds] } }
                    : {})
              },
              select: {
                id: true, code: true, projectId: true, procurementId: true, procurementVersionId: true, status: true, createdAt: true,
                handlerUserId: true, createdByUserId: true,
                companyPaymentAmountCents: true, canceledCompanyPaymentAmountCents: true, invalidatedAt: true, closedShortReason: true, paymentNote: true,
                payeeNameSnapshot: true, payerCompanyNameSnapshot: true, payerAccountKind: true, updatedAt: true
              },
              take: remaining + 1
            }))
              : [];
          const spotPayments = rawSpotPayments.filter((payment) => payment.invalidatedAt == null);
          const expenseBatchItems: Array<string | null> = scopedProjectIds.length
            ? scopedProjectIds
            : canReadGlobalNullProject
              ? [null]
              : [];
          const expenses = expenseClaimTypes(source, view).length &&
              expenseBatchItems.length > 0 &&
              (view !== "pending_action" || pendingExpenseClaimIds.size > 0)
              ? await collectFundsInBatches(expenseBatchItems, queryBudget,
              (ids, index, remaining) => {
                const projectBatch = ids.filter((id): id is string => id !== null);
                const scopeOr: Prisma.ExpenseClaimWhereInput[] = [
                  ...(projectBatch.length ? [{ projectId: { in: projectBatch } }] : []),
                  ...(canReadGlobalNullProject && index === 0 ? [{ projectId: null }] : [])
                ];
                return tx.expenseClaim.findMany({
                  where: {
                    OR: scopeOr,
                    claimType: { in: expenseClaimTypes(source, view) },
                    status,
                    ...(view === "pending_action"
                      ? { id: { in: [...pendingExpenseClaimIds] } }
                      : {})
                  },
                  select: {
                    id: true, code: true, claimType: true, loanFundingChannel: true, paymentSubject: true, status: true, projectId: true, reason: true,
                    companyEntityId: true, applicantUserId: true, handledByUserId: true,
                    companyEntityNameSnapshot: true, paymentSubjectNameSnapshot: true, payeeNameSnapshot: true, applicantNameSnapshot: true,
                    applicantPhoneSnapshot: true,
                    payeeAccountNameSnapshot: true, payeeBankNameSnapshot: true, payeeBankAccountSnapshot: true,
                    requestedAmountCents: true,
                    companyPayableAmountCents: true, fundedAmountCents: true, voidedRemainingAmountCents: true,
                    closedShortReason: true, createdAt: true, updatedAt: true
                  },
                  take: remaining + 1
                });
              })
              : [];
          const referencedProjectIds = [...new Set([
            ...payments.map((payment) => payment.projectId),
            ...spotPayments.map((payment) => payment.projectId),
            ...expenses.map((expense) => expense.projectId)
          ].filter((projectId): projectId is string => Boolean(projectId)))];
          const projects = await collectFundsInBatches(
            referencedProjectIds,
            queryBudget,
            (ids, _index, remaining) => tx.project.findMany({
              where: { id: { in: ids } },
              select: { id: true, code: true, name: true },
              take: remaining + 1
            })
          );
          const referencedContractIds = [
            ...new Set(
              payments
                .map((payment) => payment.contractId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const referencedContractVersionIds = [
            ...new Set(
              payments
                .map((payment) => payment.contractVersionId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const referencedAffiliateContractFactIds = [
            ...new Set(
              payments
                .map((payment) => payment.affiliateContractFactId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const referencedSettlementIds = [
            ...new Set(
              payments
                .map((payment) => payment.settlementId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const referencedSpotProcurementIds = [
            ...new Set(
              spotPayments
                .map((payment) => payment.procurementId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const contracts =
            referencedContractIds.length && typeof tx.contract?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedContractIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.contract.findMany({
                      where: { id: { in: ids } },
                      select: {
                        id: true,
                        code: true,
                        temporaryCode: true,
                        name: true,
                        contractTypeKey: true,
                        ownerUserId: true,
                        companyEntityName: true,
                        counterparty: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const settlements =
            referencedSettlementIds.length && typeof tx.settlement?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedSettlementIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.settlement.findMany({
                      where: { id: { in: ids } },
                      select: { id: true, code: true },
                      take: remaining + 1
                    })
                )
              : [];
          const spotProcurements =
            referencedSpotProcurementIds.length && typeof tx.spotProcurement?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedSpotProcurementIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.spotProcurement.findMany({
                      where: { id: { in: ids } },
                      select: { id: true, code: true },
                      take: remaining + 1
                    })
                )
              : [];
          const referencedPaymentPlanIds = [
            ...new Set(
              payments
                .map((payment) => payment.paymentPlanId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const paymentPlanBoundRequestIds = payments
            .filter((payment) => Boolean(payment.paymentPlanId))
            .map((payment) => payment.id);
          const paymentPlans =
            referencedPaymentPlanIds.length && typeof tx.paymentPlan?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedPaymentPlanIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.paymentPlan.findMany({
                      where: { id: { in: ids } },
                      select: {
                        id: true,
                        code: true,
                        title: true,
                        createdByUserId: true,
                        submittedByUserId: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const paymentPlanItems =
            paymentPlanBoundRequestIds.length && typeof tx.paymentPlanItem?.findMany === "function"
              ? await collectFundsInBatches(
                  paymentPlanBoundRequestIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.paymentPlanItem.findMany({
                      where: { paymentRequestId: { in: ids } },
                      select: {
                        paymentRequestId: true,
                        plannedPayerAccountScopeKey: true,
                        plannedPayerAccountNameSnapshot: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const paymentApprovals =
            payments.length && typeof tx.approvalInstance?.findMany === "function"
              ? await collectFundsInBatches(
                  payments.map((payment) => payment.id),
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.approvalInstance.findMany({
                      where: {
                        businessType: "payment_request",
                        businessId: { in: ids }
                      },
                      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
                      select: { businessId: true, applicantUserId: true },
                      take: remaining + 1
                    })
                )
              : [];
          const contractVersions =
            referencedContractVersionIds.length && typeof tx.contractVersion?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedContractVersionIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.contractVersion.findMany({
                      where: { id: { in: ids } },
                      select: {
                        id: true,
                        signingSubjectType: true,
                        settlementMode: true,
                        companyEntityNameSnapshot: true,
                        affiliateNameSnapshot: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const affiliateContractClient = tx as unknown as {
            projectAffiliateContractFact?: {
              findMany?: (args: {
                where: { id: { in: string[] } };
                select: {
                  id: true;
                  contractType: true;
                  externalContractReference: true;
                  description: true;
                  recordedByUserId: true;
                  counterpartyName: true;
                  affiliateNameSnapshot: true;
                };
                take: number;
              }) => Promise<Array<{
                id: string;
                contractType?: string | null;
                externalContractReference?: string | null;
                description?: string | null;
                recordedByUserId?: string | null;
                counterpartyName: string;
                affiliateNameSnapshot: string;
              }>>;
            };
          };
          const affiliateContractFacts =
            referencedAffiliateContractFactIds.length &&
            typeof affiliateContractClient.projectAffiliateContractFact?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedAffiliateContractFactIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    affiliateContractClient.projectAffiliateContractFact!.findMany!({
                      where: { id: { in: ids } },
                      select: {
                        id: true,
                        contractType: true,
                        externalContractReference: true,
                        description: true,
                        recordedByUserId: true,
                        counterpartyName: true,
                        affiliateNameSnapshot: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const referencedUserIds = [
            ...new Set(
              [
                ...paymentApprovals.map((approval) => approval.applicantUserId),
                ...paymentPlans.flatMap((plan) => [plan.submittedByUserId, plan.createdByUserId]),
                ...contracts.map((contract) => contract.ownerUserId),
                ...affiliateContractFacts.map((fact) => fact.recordedByUserId),
                ...spotPayments.flatMap((payment) => [payment.handlerUserId, payment.createdByUserId]),
                ...expenses.flatMap((expense) => [expense.handledByUserId, expense.applicantUserId])
              ].filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const users =
            referencedUserIds.length && typeof tx.user?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedUserIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.user.findMany({
                      where: { id: { in: ids } },
                      select: { id: true, name: true },
                      take: remaining + 1
                    })
                )
              : [];
          const awaitingRefundDiscrepancies = spotPayments.length && narrowSpotPaymentIds === null
              ? await collectFundsInBatches(
                [...new Set(spotPayments.map((payment) => payment.procurementVersionId))],
                queryBudget,
                (ids, _index, remaining) => tx.spotProcurementDiscrepancy.findMany({
                  where: {
                    status: "awaiting_refund",
                    resolutionType: "full_refund",
                    invalidatedAt: null,
                    procurementVersionId: { in: ids }
                  },
                  select: { procurementId: true, procurementVersionId: true },
                  take: remaining + 1
                })
              )
            : [];
          const spotPaymentIds = spotPayments.map((payment) => payment.id);
          const executions = spotPaymentIds.length && narrowSpotPaymentIds === null
            ? await collectFundsInBatches(spotPaymentIds, queryBudget, (ids, _index, remaining) =>
              tx.spotProcurementPaymentExecution.findMany({
                where: { paymentId: { in: ids }, voidedAt: null },
                select: { id: true, paymentId: true, amountCents: true, voucherFileId: true },
                take: remaining + 1
              }))
            : [];
          const spotExecutionIds = executions.map((execution) => execution.id);
          const spotExecutionRefunds =
            spotExecutionIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
              ? await collectFundsInBatches(spotExecutionIds, queryBudget, (ids, _index, remaining) =>
                  tx.paymentExecutionRefund.findMany({
                    where: { spotProcurementPaymentExecutionId: { in: ids } },
                    select: { spotProcurementPaymentExecutionId: true, amountCents: true },
                    take: remaining + 1
                  })
                )
              : [];
          const executionVouchers = executions.length
            ? await collectFundsInBatches(executions.map((execution) => execution.id), queryBudget, (ids, _index, remaining) =>
              tx.spotProcurementPaymentExecutionVoucher.findMany({
                where: { paymentExecutionId: { in: ids } },
                select: { paymentExecutionId: true, fileId: true },
                take: remaining + 1
              }))
            : [];
          const contractPaymentIds = payments.map((payment) => payment.id);
          const contractExecutions =
            contractPaymentIds.length && typeof tx.paymentExecution?.findMany === "function"
              ? await collectFundsInBatches(contractPaymentIds, queryBudget, (ids, _index, remaining) =>
                  tx.paymentExecution.findMany({
                    where: { paymentRequestId: { in: ids } },
                    select: {
                      id: true,
                      paymentRequestId: true,
                      amountCents: true,
                      paidAt: true,
                      voucherFileId: true
                    },
                    take: remaining + 1
                  })
                )
              : [];
          const contractExecutionIds = contractExecutions.map((execution) => execution.id);
          // Query contract execution sub-tables serially so FundsQueryBudget
          // (remaining/consume) and the interactive Prisma transaction never race.
          const registeredContractVouchers =
            contractExecutionIds.length && typeof tx.registeredPaymentVoucher?.findMany === "function"
              ? await collectFundsInBatches(contractExecutionIds, queryBudget, (ids, _index, remaining) =>
                  tx.registeredPaymentVoucher.findMany({
                    where: { executionId: { in: ids } },
                    select: { executionId: true, fileId: true },
                    take: remaining + 1
                  })
                )
              : [];
          const contractExecutionRefunds =
            contractExecutionIds.length && typeof tx.paymentExecutionRefund?.findMany === "function"
              ? await collectFundsInBatches(contractExecutionIds, queryBudget, (ids, _index, remaining) =>
                  tx.paymentExecutionRefund.findMany({
                    where: { paymentExecutionId: { in: ids } },
                    select: { paymentExecutionId: true, amountCents: true },
                    take: remaining + 1
                  })
                )
              : [];
          const contractExecutionCorrections =
            contractExecutionIds.length && typeof tx.paymentExecutionCorrection?.findMany === "function"
              ? await collectFundsInBatches(contractExecutionIds, queryBudget, (ids, _index, remaining) =>
                  tx.paymentExecutionCorrection.findMany({
                    where: { paymentExecutionId: { in: ids }, status: "confirmed" },
                    orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }],
                    select: {
                      paymentExecutionId: true,
                      originalAmountCents: true,
                      correctedAmountCents: true,
                      amountDeltaCents: true,
                      originalPaidAt: true,
                      correctedPaidAt: true
                    },
                    take: remaining + 1
                  })
                )
              : [];
          const voucherFileIds = [...new Set([
            ...executions.map((execution) => execution.voucherFileId),
            ...executionVouchers.map((voucher) => voucher.fileId),
            ...contractExecutions.map((execution) => execution.voucherFileId),
            ...registeredContractVouchers.map((voucher) => voucher.fileId)
          ].filter((fileId): fileId is string => Boolean(fileId)))];
          const activeVoucherFileIds = voucherFileIds.length
            ? new Set((await collectFundsInBatches(voucherFileIds, queryBudget, (ids, _index, remaining) =>
              tx.fileObject.findMany({
                where: { id: { in: ids }, storageStatus: "active" },
                select: { id: true },
                take: remaining + 1
              }))).map((file) => file.id))
            : new Set<string>();
          // Read-only summary enrichment sub-tables: run serially under queryBudget so interactive tx & budget never race.
          const referencedSpotVersionIds = [
            ...new Set(
              spotPayments
                .map((payment) => payment.procurementVersionId)
                .filter((id): id is string => typeof id === "string" && id.length > 0)
            )
          ];
          const spotSummaryClient = tx as unknown as {
            spotProcurementVersion?: {
              findMany?: (args: {
                where: { id: { in: string[] } };
                select: { id: true; purchaserNameSnapshot: true; applicationNameSnapshot: true };
                take: number;
              }) => Promise<Array<{
                id: string;
                purchaserNameSnapshot?: string | null;
                applicationNameSnapshot?: string | null;
              }>>;
            };
            spotProcurementLine?: {
              findMany?: (args: {
                where: { versionId: { in: string[] } };
                orderBy: { sortOrder: "asc" };
                select: { id: true; versionId: true; materialName: true };
                take: number;
              }) => Promise<Array<{
                id: string;
                versionId: string;
                materialName: string;
              }>>;
            };
            spotProcurementPaymentLine?: {
              findMany?: (args: {
                where: { paymentId: { in: string[] } };
                orderBy: { sortOrder: "asc" };
                select: {
                  paymentId: true;
                  procurementLineId: true;
                  expectedInvoiceCondition: true;
                  vatRateLabelSnapshot: true;
                };
                take: number;
              }) => Promise<Array<{
                paymentId: string;
                procurementLineId?: string | null;
                expectedInvoiceCondition?: string | null;
                vatRateLabelSnapshot?: string | null;
              }>>;
            };
            expenseClaimLine?: {
              findMany?: (args: {
                where: { expenseClaimId: { in: string[] } };
                orderBy: { sortOrder: "asc" };
                select: {
                  expenseClaimId: true;
                  evidenceType: true;
                  receiptCount: true;
                  expenseCategory: true;
                };
                take: number;
              }) => Promise<Array<{
                expenseClaimId: string;
                evidenceType?: string | null;
                receiptCount?: number | null;
                expenseCategory?: string | null;
              }>>;
            };
          };
          const spotProcurementVersions =
            referencedSpotVersionIds.length &&
            typeof spotSummaryClient.spotProcurementVersion?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedSpotVersionIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    spotSummaryClient.spotProcurementVersion!.findMany!({
                      where: { id: { in: ids } },
                      select: {
                        id: true,
                        purchaserNameSnapshot: true,
                        applicationNameSnapshot: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const spotProcurementLines =
            referencedSpotVersionIds.length &&
            typeof spotSummaryClient.spotProcurementLine?.findMany === "function"
              ? await collectFundsInBatches(
                  referencedSpotVersionIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    spotSummaryClient.spotProcurementLine!.findMany!({
                      where: { versionId: { in: ids } },
                      orderBy: { sortOrder: "asc" },
                      select: { id: true, versionId: true, materialName: true },
                      take: remaining + 1
                    })
                )
              : [];
          const spotProcurementPaymentLines =
            spotPaymentIds.length &&
            typeof spotSummaryClient.spotProcurementPaymentLine?.findMany === "function"
              ? await collectFundsInBatches(
                  spotPaymentIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    spotSummaryClient.spotProcurementPaymentLine!.findMany!({
                      where: { paymentId: { in: ids } },
                      orderBy: { sortOrder: "asc" },
                      select: {
                        paymentId: true,
                        procurementLineId: true,
                        expectedInvoiceCondition: true,
                        vatRateLabelSnapshot: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const expenseIds = expenses.map((expense) => expense.id);
          const expenseClaimExecutions =
            expenseIds.length &&
            typeof (tx as unknown as { expenseClaimPaymentExecution?: { findMany?: unknown } })
              .expenseClaimPaymentExecution?.findMany === "function"
              ? await collectFundsInBatches(expenseIds, queryBudget, (ids, _index, remaining) =>
                  tx.expenseClaimPaymentExecution.findMany({
                    where: {
                      expenseClaimId: { in: ids },
                      status: "confirmed",
                      reversedAt: null
                    },
                    select: { id: true, expenseClaimId: true, amountCents: true },
                    take: remaining + 1
                  })
                )
              : [];
          const expenseClaimExecutionIds = expenseClaimExecutions.map((exec) => exec.id);
          const expenseExecutionRefunds =
            expenseClaimExecutionIds.length &&
            typeof tx.paymentExecutionRefund?.findMany === "function"
              ? await collectFundsInBatches(
                  expenseClaimExecutionIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    tx.paymentExecutionRefund.findMany({
                      where: { expenseClaimPaymentExecutionId: { in: ids } },
                      select: { expenseClaimPaymentExecutionId: true, amountCents: true },
                      take: remaining + 1
                    })
                )
              : [];
          const expenseClaimLines =
            expenseIds.length &&
            typeof spotSummaryClient.expenseClaimLine?.findMany === "function"
              ? await collectFundsInBatches(
                  expenseIds,
                  queryBudget,
                  (ids, _index, remaining) =>
                    spotSummaryClient.expenseClaimLine!.findMany!({
                      where: { expenseClaimId: { in: ids } },
                      orderBy: { sortOrder: "asc" },
                      select: {
                        expenseClaimId: true,
                        evidenceType: true,
                        receiptCount: true,
                        expenseCategory: true
                      },
                      take: remaining + 1
                    })
                )
              : [];
          const pendingApprovalPaymentIds = payments
            .filter((payment) => payment.status === "approval_pending" && !payment.paymentPlanId)
            .map((payment) => payment.id);
          const pendingApprovalPlanIds = [
            ...new Set(
              payments
                .filter((payment) => payment.status === "approval_pending" && Boolean(payment.paymentPlanId))
                .map((payment) => payment.paymentPlanId!)
            )
          ];
          const pendingApprovalSpotIds = spotPayments
            .filter((payment) => payment.status === "approval_pending")
            .map((payment) => payment.id);
          const pendingApprovalExpenseIds = expenses
            .filter((expense) => expense.status === "approval_pending")
            .map((expense) => expense.id);
          const paymentProjectIdById = new Map(payments.map((payment) => [payment.id, payment.projectId]));
          const planProjectIdById = new Map(
            payments
              .filter((payment): payment is typeof payment & { paymentPlanId: string } => Boolean(payment.paymentPlanId))
              .map((payment) => [payment.paymentPlanId, payment.projectId])
          );
          const spotProjectIdById = new Map(spotPayments.map((payment) => [payment.id, payment.projectId]));
          const expenseProjectIdById = new Map(expenses.map((expense) => [expense.id, expense.projectId]));
          const roleRequestMap = new Map<string, RoleHolderLookupRequest>();
          const addRoleRequest = (
            key: string,
            roleKeys: readonly RoleKey[],
            projectId: string | null | undefined,
            scope: "global" | "project" | "any"
          ) => {
            if (!roleRequestMap.has(key)) {
              roleRequestMap.set(key, { key, roleKeys, projectId, scope });
            }
          };
          for (const payment of payments) {
            if (["approved_pending_payment", "partially_paid"].includes(payment.status)) {
              addRoleRequest(
                fundsFinanceRoleKey(payment.projectId),
                ["finance_staff"],
                payment.projectId,
                payment.projectId ? "any" : "global"
              );
            }
          }
          for (const payment of spotPayments) {
            if (["approved_pending_payment", "partially_paid", "paid"].includes(payment.status)) {
              addRoleRequest(
                fundsFinanceRoleKey(payment.projectId),
                ["finance_staff"],
                payment.projectId,
                payment.projectId ? "any" : "global"
              );
              if (payment.payerAccountKind === "public_cash") {
                addRoleRequest(FUNDS_PUBLIC_CASH_ROLE_KEY, ["comprehensive_director"], null, "global");
              } else if (payment.payerAccountKind !== "company") {
                addRoleRequest(
                  fundsFinanceOrPublicCashRoleKey(payment.projectId),
                  ["finance_staff", "comprehensive_director"],
                  payment.projectId,
                  "any"
                );
              }
            }
          }
          for (const expense of expenses) {
            if (
              [
                "approved_pending_payment",
                "partially_paid",
                "approved_pending_disbursement",
                "partially_disbursed"
              ].includes(expense.status)
            ) {
              const isPublicCash =
                expense.loanFundingChannel === "public_cash" || expense.paymentSubject === "public_cash";
              if (isPublicCash) {
                addRoleRequest(FUNDS_PUBLIC_CASH_ROLE_KEY, ["comprehensive_director"], null, "global");
              } else {
                addRoleRequest(
                  fundsFinanceRoleKey(expense.projectId),
                  ["finance_staff"],
                  expense.projectId,
                  expense.projectId ? "any" : "global"
                );
              }
            }
          }
          const [
            paymentApprovalSummaries,
            paymentPlanApprovalSummaries,
            spotApprovalSummaries,
            expenseApprovalSummaries,
            roleHolders
          ] = await Promise.all([
            loadActiveApprovalSummaries(tx, "payment_request", pendingApprovalPaymentIds, {
              projectIdByBusinessId: paymentProjectIdById,
              prioritizeUserId: actorUserId
            }),
            loadActiveApprovalSummaries(tx, "project_fund_plan", pendingApprovalPlanIds, {
              projectIdByBusinessId: planProjectIdById,
              prioritizeUserId: actorUserId
            }),
            loadActiveApprovalSummaries(
              tx,
              SPOT_PROCUREMENT_BUSINESS_TYPES.payment,
              pendingApprovalSpotIds,
              {
                projectIdByBusinessId: spotProjectIdById,
                prioritizeUserId: actorUserId
              }
            ),
            loadActiveApprovalSummaries(tx, "expense_claim", pendingApprovalExpenseIds, {
              projectIdByBusinessId: expenseProjectIdById,
              prioritizeUserId: actorUserId
            }),
            resolveRoleHolderNamesBatch(tx, [...roleRequestMap.values()])
          ]);
          const priorityTargets: Array<{
            businessType: PaymentQueuePriorityBusinessType;
            businessId: string;
          }> = [];
          for (const payment of payments) {
            if (["approved_pending_payment", "partially_paid"].includes(payment.status) && payment.remainingWithdrawnCents == null) {
              priorityTargets.push({ businessType: "payment_request", businessId: payment.id });
            }
          }
          for (const spot of spotPayments) {
            if (["approved_pending_payment", "partially_paid"].includes(spot.status)) {
              priorityTargets.push({ businessType: "spot_procurement_payment", businessId: spot.id });
            }
          }
          for (const exp of expenses) {
            if (["approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(exp.status)) {
              priorityTargets.push({ businessType: "expense_claim", businessId: exp.id });
            }
          }
          const paymentPriorities = await loadPaymentQueuePrioritiesMap(tx, priorityTargets);
          const actorGlobalRoles =
            priorityTargets.length > 0
              ? await loadActorGlobalRoleKeys(tx, actorUserId)
              : [];
          return {
            projects,
            contracts,
            settlements,
            spotProcurements,
            paymentPlans,
            paymentPlanItems,
            paymentApprovals,
            contractVersions,
            affiliateContractFacts,
            users,
            payments,
            spotPayments,
            expenses,
            spotProcurementVersions,
            spotProcurementLines,
            spotProcurementPaymentLines,
            expenseClaimLines,
            awaitingRefundDiscrepancies,
            executions,
            spotExecutionRefunds,
            executionVouchers,
            expenseClaimExecutions,
            expenseExecutionRefunds,
            contractExecutions,
            registeredContractVouchers,
            contractExecutionRefunds,
            contractExecutionCorrections,
            activeVoucherFileIds,
            pendingContractPaymentIds,
            pendingSpotPaymentIds,
            pendingExpenseClaimIds,
            executionCapabilities,
            narrowRefundPaymentIds: narrowSpotPaymentIds?.refundPaymentIds ?? new Set<string>(),
            narrowEvidencePaymentIds: narrowSpotPaymentIds?.evidencePaymentIds ?? new Set<string>(),
            databaseCounts,
            paymentApprovalSummaries,
            paymentPlanApprovalSummaries,
            spotApprovalSummaries,
            expenseApprovalSummaries,
            roleHolders,
            paymentPriorities,
            actorGlobalRoles
          };
        }
      );
    const projection = snapshot;
    const {
      projects,
      contracts,
      settlements,
      spotProcurements,
      paymentPlans,
      paymentPlanItems,
      paymentApprovals,
      contractVersions,
      affiliateContractFacts,
      users,
      payments,
      spotPayments,
      expenses,
      spotProcurementVersions,
      spotProcurementLines,
      spotProcurementPaymentLines,
      expenseClaimLines,
      awaitingRefundDiscrepancies,
      executions,
      spotExecutionRefunds,
      executionVouchers,
      expenseClaimExecutions,
      expenseExecutionRefunds,
      contractExecutions,
      registeredContractVouchers,
      contractExecutionRefunds,
      contractExecutionCorrections,
      activeVoucherFileIds,
      pendingContractPaymentIds,
      pendingSpotPaymentIds,
      pendingExpenseClaimIds,
      executionCapabilities,
      narrowRefundPaymentIds,
      narrowEvidencePaymentIds,
      databaseCounts,
      paymentApprovalSummaries,
      paymentPlanApprovalSummaries,
      spotApprovalSummaries,
      expenseApprovalSummaries,
      roleHolders,
      paymentPriorities,
      actorGlobalRoles
    } = snapshot.additional;
    const pendingRefundSpotPaymentIds = new Set([
      ...narrowRefundPaymentIds,
      ...awaitingRefundDiscrepancies
        .map((discrepancy) => spotPaymentRefundOwnerId(discrepancy, spotPayments))
        .filter((paymentId): paymentId is string => Boolean(paymentId))
    ]);
    const vouchersByExecutionId = new Map<string, Array<{ fileId: string }>>();
    for (const voucher of executionVouchers) {
      vouchersByExecutionId.set(voucher.paymentExecutionId, [
        ...(vouchersByExecutionId.get(voucher.paymentExecutionId) ?? []),
        { fileId: voucher.fileId }
      ]);
    }
    const pendingEvidenceSpotPaymentIds = new Set([
      ...narrowEvidencePaymentIds,
      ...executions
        .filter((execution) => !executionHasActiveVoucher(execution, activeVoucherFileIds, vouchersByExecutionId))
        .map((execution) => execution.paymentId)
    ]);
    const spotRefundByExecId = new Map<string, bigint>();
    for (const refund of spotExecutionRefunds) {
      if (!refund.spotProcurementPaymentExecutionId) continue;
      spotRefundByExecId.set(
        refund.spotProcurementPaymentExecutionId,
        (spotRefundByExecId.get(refund.spotProcurementPaymentExecutionId) ?? 0n) +
          refund.amountCents
      );
    }
    const spotExecNetByPaymentId = new Map<string, bigint>();
    for (const execution of executions) {
      if (typeof (execution as { amountCents?: unknown }).amountCents !== "bigint") continue;
      const grossCents = (execution as { amountCents: bigint }).amountCents;
      const refundedCents = spotRefundByExecId.get(execution.id) ?? 0n;
      const netCents = grossCents > refundedCents ? grossCents - refundedCents : 0n;
      spotExecNetByPaymentId.set(
        execution.paymentId,
        (spotExecNetByPaymentId.get(execution.paymentId) ?? 0n) + netCents
      );
    }
    const expenseRefundByExecId = new Map<string, bigint>();
    for (const refund of expenseExecutionRefunds) {
      if (!refund.expenseClaimPaymentExecutionId) continue;
      expenseRefundByExecId.set(
        refund.expenseClaimPaymentExecutionId,
        (expenseRefundByExecId.get(refund.expenseClaimPaymentExecutionId) ?? 0n) +
          refund.amountCents
      );
    }
    const expenseExecNetByClaimId = new Map<string, bigint>();
    const expenseRefundByClaimId = new Map<string, bigint>();
    for (const execution of expenseClaimExecutions) {
      if (typeof execution.amountCents !== "bigint") continue;
      const refundedCents = expenseRefundByExecId.get(execution.id) ?? 0n;
      if (refundedCents > 0n) {
        expenseRefundByClaimId.set(
          execution.expenseClaimId,
          (expenseRefundByClaimId.get(execution.expenseClaimId) ?? 0n) + refundedCents
        );
      }
      const netCents =
        execution.amountCents > refundedCents ? execution.amountCents - refundedCents : 0n;
      expenseExecNetByClaimId.set(
        execution.expenseClaimId,
        (expenseExecNetByClaimId.get(execution.expenseClaimId) ?? 0n) + netCents
      );
    }
    const registeredContractVoucherByExecId = new Map(
      registeredContractVouchers.map((voucher) => [voucher.executionId, voucher.fileId])
    );
    const contractRefundByExecId = new Map<string, bigint>();
    for (const refund of contractExecutionRefunds) {
      if (!refund.paymentExecutionId) continue;
      contractRefundByExecId.set(
        refund.paymentExecutionId,
        (contractRefundByExecId.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents
      );
    }
    const contractCorrectionsByExecId = new Map<string, typeof contractExecutionCorrections>();
    for (const correction of contractExecutionCorrections) {
      contractCorrectionsByExecId.set(correction.paymentExecutionId, [
        ...(contractCorrectionsByExecId.get(correction.paymentExecutionId) ?? []),
        correction
      ]);
    }
    const contractExecNetByPaymentId = new Map<string, bigint>();
    const pendingEvidenceContractPaymentIds = new Set<string>();
    for (const execution of contractExecutions) {
      const execCorrections = contractCorrectionsByExecId.get(execution.id) ?? [];
      const effectiveAmountCents = execCorrections.length
        ? resolveCorrectionState(
            { amountCents: execution.amountCents, paidAt: execution.paidAt },
            execCorrections
          ).amountCents
        : execution.amountCents;
      const refundedCents = contractRefundByExecId.get(execution.id) ?? 0n;
      const netExecutionCents =
        effectiveAmountCents > refundedCents ? effectiveAmountCents - refundedCents : 0n;
      contractExecNetByPaymentId.set(
        execution.paymentRequestId,
        (contractExecNetByPaymentId.get(execution.paymentRequestId) ?? 0n) + netExecutionCents
      );
      const registeredFileId = registeredContractVoucherByExecId.get(execution.id) ?? null;
      const hasActiveVoucher = Boolean(
        (execution.voucherFileId && activeVoucherFileIds.has(execution.voucherFileId)) ||
          (registeredFileId && activeVoucherFileIds.has(registeredFileId))
      );
      if (netExecutionCents > 0n && !hasActiveVoucher) {
        pendingEvidenceContractPaymentIds.add(execution.paymentRequestId);
      }
    }
    const projectById = new Map(projects.map((project) => [project.id, project]));
    const contractById = new Map(contracts.map((contract) => [contract.id, contract]));
    const settlementById = new Map(settlements.map((settlement) => [settlement.id, settlement]));
    const spotProcurementById = new Map(
      spotProcurements.map((procurement) => [procurement.id, procurement])
    );
    const spotVersionById = new Map(
      spotProcurementVersions.map((version) => [version.id, version])
    );
    const spotLinesByVersionId = new Map<string, Array<{ id: string; materialName: string }>>();
    const spotLineNameById = new Map<string, string>();
    for (const line of spotProcurementLines) {
      const list = spotLinesByVersionId.get(line.versionId) ?? [];
      list.push({ id: line.id, materialName: line.materialName });
      spotLinesByVersionId.set(line.versionId, list);
      if (line.id) {
        spotLineNameById.set(line.id, line.materialName);
      }
    }
    const spotPaymentLinesByPaymentId = new Map<string, typeof spotProcurementPaymentLines>();
    for (const line of spotProcurementPaymentLines) {
      const list = spotPaymentLinesByPaymentId.get(line.paymentId) ?? [];
      list.push(line);
      spotPaymentLinesByPaymentId.set(line.paymentId, list);
    }
    const expenseClaimLinesByClaimId = new Map<string, typeof expenseClaimLines>();
    for (const line of expenseClaimLines) {
      const list = expenseClaimLinesByClaimId.get(line.expenseClaimId) ?? [];
      list.push(line);
      expenseClaimLinesByClaimId.set(line.expenseClaimId, list);
    }
    const paymentPlanById = new Map(paymentPlans.map((plan) => [plan.id, plan]));
    const paymentPlanItemByRequestId = new Map(
      paymentPlanItems
        .filter((item): item is typeof item & { paymentRequestId: string } => Boolean(item.paymentRequestId))
        .map((item) => [item.paymentRequestId, item])
    );
    const paymentApplicantIdByPaymentId = new Map<string, string>();
    for (const approval of paymentApprovals) {
      if (approval.businessId && approval.applicantUserId && !paymentApplicantIdByPaymentId.has(approval.businessId)) {
        paymentApplicantIdByPaymentId.set(approval.businessId, approval.applicantUserId);
      }
    }
    const contractVersionById = new Map(contractVersions.map((version) => [version.id, version]));
    const affiliateContractFactById = new Map(
      affiliateContractFacts.map((fact) => [fact.id, fact])
    );
    const userNameById = new Map(
      users
        .filter((user) => typeof user.name === "string" && user.name.trim().length > 0)
        .map((user) => [user.id, user.name.trim()])
    );
    const projectedPaidBySourceId = new Map(
      projection.sourceReferenceTotals.map((row) => [
        row.sourceReferenceId,
        BigInt(row.confirmedProjectOutflowCents)
      ])
    );
    const projectedPaid = (sourceId: string, projectId: string | null) =>
      !projection.integrity.moneyComplete || !projectId
        ? null
        : projectedPaidBySourceId.get(sourceId) ?? 0n;
    const financeStaffProjectIds = new Set(executionCapabilities.financeStaffProjectIds);
    const executableContractPaymentProjectIds = new Set(
      executionCapabilities.executableContractPaymentProjectIds
    );
    const publicCashRowKeys = new Set<string>();
    const rows: FundRow[] = [
      ...payments.map((payment) => {
        const paid = contractExecNetByPaymentId.has(payment.id)
          ? contractExecNetByPaymentId.get(payment.id)!
          : payment.paidAmountCents !== undefined &&
              payment.paidAmountCents !== null &&
              payment.paidAmountCents > 0n
            ? payment.paidAmountCents
            : projectedPaid(payment.id, payment.projectId);
        const remainderWithdrawn = payment.remainingWithdrawnCents != null;
        const effectivePayableCents = effectiveContractPaymentPayableCents(payment);
        const remainingCents = remainderWithdrawn
          ? 0n
          : effectivePayableCents <= 0n
            ? 0n
            : paid === null
              ? null
              : effectivePayableCents > paid
                ? effectivePayableCents - paid
                : 0n;
        const isPayableStatus = ["approved_pending_payment", "partially_paid"].includes(payment.status);
        const canRecordPayment =
          !remainderWithdrawn &&
          isPayableStatus &&
          effectivePayableCents > 0n &&
          (paid === null || effectivePayableCents > paid) &&
          (executableContractPaymentProjectIds.has(payment.projectId) ||
            executionCapabilities.isPublicCashCustodian);
        const pendingMyAction =
          pendingContractPaymentIds.has(payment.id) &&
          !remainderWithdrawn &&
          (!isPayableStatus || remainingCents === null || remainingCents > 0n);
        const row = this.contractPaymentRow(
          payment,
          paid,
          projectById,
          contractById,
          settlementById,
          contractVersionById,
          affiliateContractFactById,
          paymentPlanById,
          paymentPlanItemByRequestId,
          paymentApplicantIdByPaymentId,
          userNameById,
          pendingEvidenceContractPaymentIds.has(payment.id),
          pendingMyAction,
          canRecordPayment
        );
        const activeApproval = payment.paymentPlanId
          ? (paymentPlanApprovalSummaries?.get(payment.paymentPlanId) ?? null)
          : (paymentApprovalSummaries?.get(payment.id) ?? null);
        return {
          ...row,
          ...resolveFundRowPendingHandlers({
            row,
            activeApproval,
            roleHolders,
            channel: "company"
          })
        };
      }),
      ...spotPayments.map((payment) => {
        const paid = spotExecNetByPaymentId.has(payment.id)
          ? spotExecNetByPaymentId.get(payment.id)!
          : projectedPaid(payment.id, payment.projectId);
        const pendingRefund = pendingRefundSpotPaymentIds.has(payment.id);
        const effectivePayableCents = effectiveSpotPaymentPayableCents(payment);
        const remainingCents = effectivePayableCents <= 0n
          ? 0n
          : paid === null
            ? null
            : effectivePayableCents > paid
              ? effectivePayableCents - paid
              : 0n;
        const canFinancePay =
          financeStaffProjectIds.has(payment.projectId) ||
          executionCapabilities.hasGlobalFinanceStaff;
        const canExecuteChannel =
          payment.payerAccountKind === "public_cash"
            ? executionCapabilities.isPublicCashCustodian
            : payment.payerAccountKind === "company"
              ? canFinancePay
              : canFinancePay || executionCapabilities.isPublicCashCustodian;
        const isPayableStatus = ["approved_pending_payment", "partially_paid"].includes(payment.status);
        const canRecordPayment =
          !pendingRefund &&
          isPayableStatus &&
          effectivePayableCents > 0n &&
          (paid === null || effectivePayableCents > paid) &&
          canExecuteChannel;
        const pendingMyAction =
          pendingSpotPaymentIds.has(payment.id) &&
          (!isPayableStatus || remainingCents === null || remainingCents > 0n);
        if (payment.payerAccountKind === "public_cash") {
          publicCashRowKeys.add(`spot_procurement_payment:${payment.id}`);
        }
        const row = this.spotPaymentRow(
          payment,
          paid,
          projectById,
          spotProcurementById,
          spotVersionById,
          spotLinesByVersionId,
          spotLineNameById,
          spotPaymentLinesByPaymentId,
          userNameById,
          pendingRefund,
          pendingEvidenceSpotPaymentIds.has(payment.id),
          pendingMyAction,
          canRecordPayment
        );
        const channel =
          payment.payerAccountKind === "public_cash"
            ? "public_cash"
            : payment.payerAccountKind === "company"
              ? "company"
              : "either";
        return {
          ...row,
          ...resolveFundRowPendingHandlers({
            row,
            activeApproval: spotApprovalSummaries?.get(payment.id) ?? null,
            roleHolders,
            channel
          })
        };
      }),
      ...expenses.flatMap((expense) => {
        const isNonProjectExpense =
          expense.projectId === null &&
          (expense.claimType === "reimbursement" ||
            expense.claimType === "incidental_expense" ||
            expense.claimType === "loan");
        const nonProjectRefundCents =
          expense.claimType === "loan" ? 0n : (expenseRefundByClaimId.get(expense.id) ?? 0n);
        const nonProjectNetFunded =
          expense.fundedAmountCents > nonProjectRefundCents
            ? expense.fundedAmountCents - nonProjectRefundCents
            : 0n;
        const paid = isNonProjectExpense
          ? nonProjectNetFunded
          : expense.claimType === "loan" && expense.loanFundingChannel === "public_cash"
            ? expense.fundedAmountCents
            : expenseExecNetByClaimId.has(expense.id)
              ? expenseExecNetByClaimId.get(expense.id)!
              : projectedPaid(expense.id, expense.projectId);
        const canFinancePay = expense.projectId
          ? financeStaffProjectIds.has(expense.projectId)
          : executionCapabilities.hasGlobalFinanceStaff;
        const voidedRemainingCents =
          (expense as { voidedRemainingAmountCents?: bigint | null }).voidedRemainingAmountCents ?? 0n;
        const loanEffectiveTargetCents =
          expense.requestedAmountCents > voidedRemainingCents
            ? expense.requestedAmountCents - voidedRemainingCents
            : 0n;
        const canRecordPayment =
          expense.claimType === "loan"
            ? ["approved_pending_disbursement", "partially_disbursed"].includes(expense.status) &&
              (paid === null || loanEffectiveTargetCents > paid) &&
              (expense.loanFundingChannel === "public_cash"
                ? executionCapabilities.isPublicCashCustodian
                : canFinancePay)
            : ["approved_pending_payment", "partially_paid"].includes(expense.status) &&
              (paid === null || expense.companyPayableAmountCents > paid) &&
              (executionCapabilities.isPublicCashCustodian || canFinancePay);
        const isPublicCash =
          expense.claimType === "loan"
            ? expense.loanFundingChannel === "public_cash"
            : expense.paymentSubject === "public_cash";
        return this.expenseRows(
          expense,
          paid,
          projectById,
          userNameById,
          expenseClaimLinesByClaimId.get(expense.id) ?? [],
          pendingExpenseClaimIds.has(expense.id),
          canRecordPayment
        ).map((row) => {
          if (isPublicCash) {
            publicCashRowKeys.add(`${row.source}:${row.id}`);
          }
          return {
            ...row,
            ...resolveFundRowPendingHandlers({
              row,
              activeApproval: expenseApprovalSummaries?.get(expense.id) ?? null,
              roleHolders,
              channel: isPublicCash ? "public_cash" : "company"
            })
          };
        });
      })
    ];
    const remainderWithdrawnContractPaymentIds = new Set(
      payments
        .filter((payment) => payment.remainingWithdrawnCents != null)
        .map((payment) => payment.id)
    );
    const isRemainderWithdrawn = (row: FundRow) =>
      row.source === "contract_payment" && remainderWithdrawnContractPaymentIds.has(row.id);
    const formalRows = rows.filter((row) => this.isFormal(row));
    const priorityMap = paymentPriorities ?? new Map();
    const globalRoles: readonly string[] = actorGlobalRoles ?? [];
    const projectFinanceSet = new Set(executionCapabilities.financeStaffProjectIds ?? []);
    for (const row of formalRows) {
      const isPayableRow =
        ["approved_pending_payment", "partially_paid", "approved_pending_disbursement", "partially_disbursed"].includes(row.status) &&
        row.remainingAmountCents !== "0" &&
        !isRemainderWithdrawn(row);
      if (!isPayableRow) continue;
      const businessType: PaymentQueuePriorityBusinessType =
        row.source === "contract_payment"
          ? "payment_request"
          : row.source === "spot_procurement_payment"
            ? "spot_procurement_payment"
            : "expense_claim";
      const info = priorityMap.get(paymentQueuePriorityKey(businessType, row.id));
      const isPublicCashRow = publicCashRowKeys.has(`${row.source}:${row.id}`);
      const canSet = canActorManagePaymentQueuePriority({
        projectId: row.project?.id ?? null,
        isPublicCashEligible: isPublicCashRow,
        globalRoles,
        projectRoles: row.project?.id && projectFinanceSet.has(row.project.id) ? ["finance_staff"] : []
      });
      row.paymentPriorityBusinessType = businessType;
      row.paymentPriority = info?.priority ?? "normal";
      row.paymentPriorityNote = info?.note ?? null;
      row.paymentPriorityUpdatedByName = info?.updatedByName ?? null;
      row.paymentPriorityUpdatedAt = info?.updatedAt ?? null;
      row.canSetPaymentPriority = canSet;
    }
    const sourceRows = formalRows.filter((row) => !source || row.source === source);
    const applyPriorityTier =
      sort === "priority:asc" ||
      view === "pending_action" ||
      view === "pending_funds" ||
      view === "partial_payment";
    const selected = sourceRows
      .filter((row) => this.inView(row, view, isRemainderWithdrawn(row)))
      .sort((left, right) => {
        if (applyPriorityTier) {
          const prioDiff =
            paymentQueuePriorityRank(left.paymentPriority) -
            paymentQueuePriorityRank(right.paymentPriority);
          if (prioDiff !== 0) return prioDiff;
        }
        return this.compareRows(left, right, sort === "priority:asc" ? "createdAt:asc" : sort);
      });

    const response = {
      view,
      source: source ?? "all",
      publicCashCustodySetupRequired: executionCapabilities.needsPublicCashCustodianSetup,
      items: selected,
      viewCounts: databaseCounts?.viewCounts ?? Object.fromEntries(
        FUND_VIEWS.map((candidate) => [
          candidate,
          sourceRows.filter((row) => this.inView(row, candidate, isRemainderWithdrawn(row))).length
        ])
      ) as Record<FundView, number>,
      sourceCounts: databaseCounts?.sourceCounts ?? Object.fromEntries(
        FUND_SOURCES.map((candidate) => [candidate, formalRows.filter((row) => row.source === candidate).length])
      ) as Record<FundSource, number>
    };
    if (Buffer.byteLength(JSON.stringify(response), "utf8") > RESPONSE_BUDGET_BYTES) {
      throw new PayloadTooLargeException("资金工作台响应超出安全预算，请收窄视图或来源筛选");
    }
    return response;
  }

  private contractPaymentRow(
    payment: {
      id: string;
      code: string;
      projectId: string;
      settlementId: string | null;
      contractId?: string | null;
      contractVersionId?: string | null;
      affiliateContractFactId?: string | null;
      paymentPlanId?: string | null;
      paymentMatter?: string | null;
      sourceType: string;
      paymentSubjectType?: string | null;
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents?: bigint | null;
      paidAmountCents?: bigint | null;
      remainingWithdrawnCents?: bigint | null;
      remainingVoidedAt?: Date | null;
      remainingVoidReason?: string | null;
      createdAt?: Date;
      updatedAt: Date;
    },
    paidAmountCents: bigint | null,
    projectById: Map<string, { id: string; code: string; name: string }>,
    contractById: Map<
      string,
      {
        id: string;
        code?: string | null;
        temporaryCode?: string | null;
        name?: string | null;
        contractTypeKey?: string | null;
        ownerUserId?: string | null;
        companyEntityName: string | null;
        counterparty: string;
      }
    >,
    settlementById: Map<string, { id: string; code: string }>,
    contractVersionById: Map<
      string,
      {
        id: string;
        signingSubjectType: string | null;
        settlementMode?: string | null;
        companyEntityNameSnapshot: string | null;
        affiliateNameSnapshot: string | null;
      }
    >,
    affiliateContractFactById: Map<
      string,
      {
        id: string;
        contractType?: string | null;
        externalContractReference?: string | null;
        description?: string | null;
        recordedByUserId?: string | null;
        counterpartyName: string;
        affiliateNameSnapshot: string;
      }
    >,
    paymentPlanById: Map<
      string,
      {
        id: string;
        code: string;
        title: string;
        createdByUserId: string;
        submittedByUserId: string | null;
      }
    >,
    paymentPlanItemByRequestId: Map<
      string,
      {
        paymentRequestId: string;
        plannedPayerAccountScopeKey: string | null;
        plannedPayerAccountNameSnapshot: string | null;
      }
    >,
    paymentApplicantIdByPaymentId: Map<string, string>,
    userNameById: Map<string, string>,
    pendingEvidence: boolean,
    pendingMyAction: boolean,
    canRecordPayment: boolean
  ): FundRow {
    const contract = payment.contractId ? contractById.get(payment.contractId) : undefined;
    const settlement = payment.settlementId ? settlementById.get(payment.settlementId) : undefined;
    const version = payment.contractVersionId
      ? contractVersionById.get(payment.contractVersionId)
      : undefined;
    const affiliateFact = payment.affiliateContractFactId
      ? affiliateContractFactById.get(payment.affiliateContractFactId)
      : undefined;
    const payerName =
      version?.signingSubjectType === "affiliate"
        ? version.affiliateNameSnapshot?.trim() ||
          affiliateFact?.affiliateNameSnapshot?.trim() ||
          contract?.companyEntityName?.trim() ||
          null
        : version?.companyEntityNameSnapshot?.trim() ||
          contract?.companyEntityName?.trim() ||
          affiliateFact?.affiliateNameSnapshot?.trim() ||
          null;
    const payeeName =
      contract?.counterparty?.trim() ||
      affiliateFact?.counterpartyName?.trim() ||
      null;
    const baseSourceDocument = payment.settlementId
      ? "合同结算付款"
      : payment.sourceType === "contract_advance"
        ? "合同预付款"
        : payment.sourceType === "affiliate_direct_payment"
          ? "表外合同直接付款"
          : payment.sourceType === "affiliate_settlement_fact"
            ? "表外合同结算付款"
            : "合同付款";
    const contractRef =
      contract?.code?.trim() ||
      contract?.temporaryCode?.trim() ||
      affiliateFact?.externalContractReference?.trim() ||
      null;
    const settlementRef = settlement?.code?.trim() || null;
    const sourceRefs = [settlementRef, contractRef].filter((value): value is string => Boolean(value));
    const sourceDocument = sourceRefs.length
      ? `${baseSourceDocument}（${sourceRefs.join(" / ")}）`
      : baseSourceDocument;
    const parentPlan = payment.paymentPlanId ? paymentPlanById.get(payment.paymentPlanId) : undefined;
    const parentPlanItem = payment.paymentPlanId ? paymentPlanItemByRequestId.get(payment.id) : undefined;
    const approvalApplicantId =
      paymentApplicantIdByPaymentId.get(payment.id) ??
      parentPlan?.submittedByUserId ??
      parentPlan?.createdByUserId;
    const applicantName =
      (approvalApplicantId ? userNameById.get(approvalApplicantId) : undefined) ??
      (contract?.ownerUserId ? userNameById.get(contract.ownerUserId) : undefined) ??
      (affiliateFact?.recordedByUserId ? userNameById.get(affiliateFact.recordedByUserId) : undefined) ??
      null;
    const handlerName =
      (contract?.ownerUserId ? userNameById.get(contract.ownerUserId) : undefined) ??
      (affiliateFact?.recordedByUserId ? userNameById.get(affiliateFact.recordedByUserId) : undefined) ??
      applicantName;
    const plannedAccountName = parentPlanItem?.plannedPayerAccountNameSnapshot?.trim() || null;
    const summaryTags = buildPaymentSummaryTags({
      sourceType: payment.sourceType,
      settlementId: payment.settlementId,
      signingSubjectType: version?.signingSubjectType,
      paymentSubjectType: payment.paymentSubjectType,
      affiliateContractFactId: payment.affiliateContractFactId,
      contractTypeKey: contract?.contractTypeKey ?? affiliateFact?.contractType,
      settlementMode: version?.settlementMode,
      order: "subject_first"
    });
    const extra: Partial<FundRow> = {
      ...(summaryTags?.length ? { summaryTags } : {}),
      ...(payment.remainingWithdrawnCents != null && payment.remainingWithdrawnCents > 0n
        ? {
            voidedRemainingAmountCents: moneyCentsToApi(payment.remainingWithdrawnCents),
            closedShortReason: payment.remainingVoidReason?.trim() || null
          }
        : {}),
      ...(payment.paymentPlanId
        ? {
            paymentPlanId: payment.paymentPlanId,
            paymentPlanCode: parentPlan?.code ?? null,
            paymentPlanTitle: parentPlan?.title ?? null,
            plannedFundAccountLabel: plannedAccountName,
            plannedPayerAccountNameSnapshot: plannedAccountName
          }
        : {})
    };
    const remainderWithdrawn = payment.remainingWithdrawnCents != null;
    const effectivePayableCents = effectiveContractPaymentPayableCents(payment);
    return this.row({
      id: payment.id,
      code: payment.code,
      source: "contract_payment",
      project: projectById.get(payment.projectId) ?? null,
      sourceDocument,
      reason:
        payment.paymentMatter?.trim() ||
        contract?.name?.trim() ||
        affiliateFact?.description?.trim() ||
        "合同付款申请",
      payeeName,
      payerName,
      handlerName,
      applicantName,
      requested: effectivePayableCents,
      paid: paidAmountCents,
      remainderWithdrawn,
      remainingVoidedAt: payment.remainingVoidedAt ?? null,
      status: payment.status,
      pendingEvidence,
      pendingMyAction,
      canRecordPayment,
      createdAt: payment.createdAt ?? payment.updatedAt,
      updatedAt: payment.updatedAt,
      ...(Object.keys(extra).length ? { extra } : {})
    });
  }

  private spotPaymentRow(payment: {
    id: string; code: string; projectId: string; procurementId: string; procurementVersionId: string; status: string; createdAt: Date;
    handlerUserId?: string | null; createdByUserId?: string | null;
    companyPaymentAmountCents: bigint; canceledCompanyPaymentAmountCents?: bigint | null; invalidatedAt?: Date | null; closedShortReason?: string | null; paymentNote: string | null;
    payeeNameSnapshot: string | null; payerCompanyNameSnapshot: string | null; payerAccountKind?: string | null; updatedAt: Date;
  }, paidAmountCents: bigint | null, projectById: Map<string, { id: string; code: string; name: string }>, spotProcurementById: Map<string, { id: string; code: string }>, spotVersionById: Map<string, { id: string; purchaserNameSnapshot?: string | null; applicationNameSnapshot?: string | null }>, spotLinesByVersionId: Map<string, Array<{ id: string; materialName: string }>>, spotLineNameById: Map<string, string>, spotPaymentLinesByPaymentId: Map<string, Array<{ procurementLineId?: string | null; expectedInvoiceCondition?: string | null; vatRateLabelSnapshot?: string | null }>>, userNameById: Map<string, string>, pendingRefund: boolean, pendingEvidence: boolean, pendingMyAction: boolean, canRecordPayment: boolean): FundRow {
    const payerName =
      payment.payerCompanyNameSnapshot ??
      (payment.payerAccountKind === "public_cash"
        ? "公共现金"
        : payment.payerAccountKind === "pending"
          ? "待付款时确定"
          : null);
    const procurementCode = spotProcurementById.get(payment.procurementId)?.code?.trim() || null;
    const spotVersion = spotVersionById.get(payment.procurementVersionId);
    const purchaserName = cleanSummaryText(spotVersion?.purchaserNameSnapshot);
    const versionApplicantName = cleanSummaryText(spotVersion?.applicationNameSnapshot);
    const handlerName =
      (payment.handlerUserId ? userNameById.get(payment.handlerUserId) : undefined) ??
      (payment.createdByUserId ? userNameById.get(payment.createdByUserId) : undefined) ??
      purchaserName ??
      null;
    const applicantName =
      (payment.createdByUserId ? userNameById.get(payment.createdByUserId) : undefined) ??
      versionApplicantName ??
      handlerName;
    const paymentLines = spotPaymentLinesByPaymentId.get(payment.id) ?? [];
    const paidMaterialNames = paymentLines
      .map((line) => (line.procurementLineId ? spotLineNameById.get(line.procurementLineId) : undefined))
      .filter((name): name is string => Boolean(name));
    const versionMaterialNames = (spotLinesByVersionId.get(payment.procurementVersionId) ?? []).map(
      (line) => line.materialName
    );
    const materialSummary = formatItemListSummary(
      paidMaterialNames.length ? paidMaterialNames : versionMaterialNames
    );
    const invoiceSummary = summarizeSpotPaymentInvoiceTag(paymentLines);
    const summaryTags = buildSummaryTags([invoiceSummary, materialSummary]);
    const canceledCents = payment.canceledCompanyPaymentAmountCents ?? 0n;
    const extra: Partial<FundRow> = {
      ...(summaryTags?.length ? { summaryTags } : {}),
      ...(purchaserName ? { purchaserName } : {}),
      ...(materialSummary ? { materialSummary } : {}),
      ...(invoiceSummary ? { invoiceSummary } : {}),
      ...(canceledCents > 0n || payment.closedShortReason?.trim()
        ? {
            voidedRemainingAmountCents: canceledCents > 0n ? moneyCentsToApi(canceledCents) : null,
            closedShortReason: payment.closedShortReason?.trim() || null
          }
        : {})
    };
    const effectivePayableCents = effectiveSpotPaymentPayableCents(payment);
    return this.row({
      id: payment.id,
      code: payment.code,
      source: "spot_procurement_payment",
      project: projectById.get(payment.projectId) ?? null,
      sourceDocument: procurementCode ? `零星材料付款（${procurementCode}）` : "零星材料付款",
      reason: payment.paymentNote || "零星材料采购付款",
      payeeName: payment.payeeNameSnapshot,
      payerName,
      handlerName,
      applicantName,
      requested: effectivePayableCents,
      paid: paidAmountCents,
      status: payment.status,
      pendingRefund,
      pendingEvidence,
      pendingMyAction,
      canRecordPayment,
      createdAt: payment.createdAt ?? payment.updatedAt,
      updatedAt: payment.updatedAt,
      ...(Object.keys(extra).length ? { extra } : {})
    });
  }

  private expenseRows(expense: {
    id: string; code: string; claimType: string; loanFundingChannel?: string | null; paymentSubject?: string | null; status: string; projectId: string | null; reason: string;
    companyEntityId?: string | null; applicantUserId?: string | null; handledByUserId?: string | null;
    companyEntityNameSnapshot: string | null; paymentSubjectNameSnapshot: string | null; payeeNameSnapshot: string | null; applicantNameSnapshot?: string;
    applicantPhoneSnapshot?: string | null;
    payeeAccountNameSnapshot?: string | null; payeeBankNameSnapshot?: string | null; payeeBankAccountSnapshot?: string | null;
    requestedAmountCents: bigint;
    companyPayableAmountCents: bigint; voidedRemainingAmountCents?: bigint | null; closedShortReason?: string | null; createdAt?: Date; updatedAt: Date;
  }, paidAmountCents: bigint | null, projectById: Map<string, { id: string; code: string; name: string }>, userNameById: Map<string, string>, expenseLines: ReadonlyArray<{ evidenceType?: string | null; receiptCount?: number | null; expenseCategory?: string | null }>, pendingMyAction: boolean, canRecordPayment: boolean): FundRow[] {
    const project = expense.projectId ? projectById.get(expense.projectId) ?? null : null;
    const expensePayerName =
      expense.paymentSubjectNameSnapshot ??
      (expense.paymentSubject === "public_cash"
        ? "公共现金"
        : expense.paymentSubject === "pending"
          ? "待付款时确定"
          : expense.companyEntityNameSnapshot);
    const payeeIdentity = computeExpensePayeeIdentity({
      applicantUserId: expense.applicantUserId,
      applicantNameSnapshot: expense.applicantNameSnapshot,
      payeeNameSnapshot: expense.payeeNameSnapshot,
      payeeAccountNameSnapshot: expense.payeeAccountNameSnapshot
    });
    const resolvedPayeeName =
      resolveExpensePayeeName(expense) ?? (payeeIdentity.effectivePayeeName || null);
    const applicantName =
      expense.applicantNameSnapshot?.trim() ||
      (expense.applicantUserId ? userNameById.get(expense.applicantUserId) : undefined) ||
      null;
    const handlerName =
      (expense.handledByUserId ? userNameById.get(expense.handledByUserId) : undefined) ??
      applicantName;
    const createdAt = expense.createdAt ?? expense.updatedAt;
    const lineSummary = summarizeExpenseClaimLines(expenseLines);
    const invoiceSummary = lineSummary.invoiceSummary;
    const summaryTags = buildSummaryTags([
      expense.projectId ? null : "公司日常",
      invoiceSummary,
      lineSummary.primaryCategory
    ]);
    const summaryExtra: Partial<FundRow> = {
      ...(summaryTags?.length ? { summaryTags } : {}),
      ...(invoiceSummary ? { invoiceSummary } : {})
    };
    const voidedRemainingCents = expense.voidedRemainingAmountCents ?? 0n;
    const closedShortMeta: Partial<FundRow> =
      voidedRemainingCents > 0n || expense.closedShortReason?.trim()
        ? {
            voidedRemainingAmountCents:
              voidedRemainingCents > 0n ? moneyCentsToApi(voidedRemainingCents) : null,
            closedShortReason: expense.closedShortReason?.trim() || null
          }
        : {};
    const batchPaymentMeta: Partial<FundRow> = {
      paymentSubject: expense.paymentSubject ?? null,
      originalDebtorCompanyId: expense.companyEntityNameSnapshot?.trim() ? (expense.companyEntityId ?? null) : null,
      payeeIdentityKey: payeeIdentity.payeeIdentityKey || null,
      effectivePayeeName: payeeIdentity.effectivePayeeName || null,
      applicantPhoneSnapshot: expense.applicantPhoneSnapshot ?? null,
      payeeAccountNameSnapshot: expense.payeeAccountNameSnapshot ?? null,
      payeeBankNameSnapshot: expense.payeeBankNameSnapshot ?? null,
      payeeBankAccountSnapshot: expense.payeeBankAccountSnapshot ?? null,
      ...summaryExtra,
      ...closedShortMeta
    };
    const isVoidedOffsetCompleted =
      expense.status === "offset_completed" && voidedRemainingCents > 0n;
    if (
      expense.claimType === "reimbursement" &&
      (expense.companyPayableAmountCents > 0n || isVoidedOffsetCompleted)
    ) {
      return [this.row({
        id: expense.id,
        code: expense.code,
        source: "expense_reimbursement",
        project,
        sourceDocument: "费用报销补付",
        reason: expense.reason,
        payeeName: resolvedPayeeName,
        payerName: expensePayerName,
        handlerName,
        applicantName,
        requested: expense.companyPayableAmountCents,
        paid: paidAmountCents,
        status: expense.status,
        pendingMyAction,
        canRecordPayment,
        createdAt,
        updatedAt: expense.updatedAt,
        extra: batchPaymentMeta
      })];
    }
    if (
      expense.claimType === "incidental_expense" &&
      (expense.companyPayableAmountCents > 0n || isVoidedOffsetCompleted)
    ) {
      return [this.row({
        id: expense.id,
        code: expense.code,
        source: "incidental_expense",
        project,
        sourceDocument: "零星费用实际付款",
        reason: expense.reason,
        payeeName: resolvedPayeeName,
        payerName: expensePayerName,
        handlerName,
        applicantName,
        requested: expense.companyPayableAmountCents,
        paid: paidAmountCents,
        status: expense.status,
        pendingMyAction,
        canRecordPayment,
        createdAt,
        updatedAt: expense.updatedAt,
        extra: batchPaymentMeta
      })];
    }
    if (expense.claimType === "loan") {
      const isPublicCash = expense.loanFundingChannel === "public_cash";
      const effectiveLoanRequested =
        expense.requestedAmountCents > voidedRemainingCents
          ? expense.requestedAmountCents - voidedRemainingCents
          : 0n;
      const loanExtra: Partial<FundRow> = {
        ...summaryExtra,
        ...closedShortMeta
      };
      return [this.row({
        id: expense.id,
        code: expense.code,
        source: "loan_disbursement",
        project,
        sourceDocument: isPublicCash ? "暂支备用金（现金放款）" : "暂支备用金（公司放款）",
        reason: expense.reason,
        payeeName: resolvedPayeeName,
        payerName: isPublicCash ? "公共现金（综合部主管）" : expense.companyEntityNameSnapshot ?? "公司账户（财务放款）",
        handlerName,
        applicantName,
        requested: effectiveLoanRequested,
        paid: paidAmountCents,
        status: expense.status,
        pendingMyAction,
        canRecordPayment,
        createdAt,
        updatedAt: expense.updatedAt,
        ...(Object.keys(loanExtra).length ? { extra: loanExtra } : {})
      })];
    }
    return [];
  }

  private row(input: {
    id: string; code: string; source: FundSource; project: { id: string; code: string; name: string } | null;
    sourceDocument: string; reason: string; payeeName: string | null; payerName: string | null;
    handlerName?: string | null; applicantName?: string | null;
    requested: bigint; paid: bigint | null; remainderWithdrawn?: boolean; remainingVoidedAt?: Date | null; status: string; pendingRefund?: boolean; pendingEvidence?: boolean; pendingMyAction?: boolean; canRecordPayment?: boolean; createdAt: Date; updatedAt: Date;
    extra?: Partial<FundRow>;
  }): FundRow {
    const remainderWithdrawn = input.remainderWithdrawn ?? false;
    const remaining = remainderWithdrawn
      ? 0n
      : input.requested <= 0n
        ? 0n
        : input.paid === null
          ? null
          : input.requested > input.paid ? input.requested - input.paid : 0n;
    return {
      id: input.id,
      code: input.code,
      source: input.source,
      project: input.project,
      sourceDocument: input.sourceDocument,
      reason: input.reason,
      payeeName: input.payeeName,
      payerName: input.payerName,
      handlerName: input.handlerName ?? null,
      applicantName: input.applicantName ?? null,
      requestedAmountCents: moneyCentsToApi(input.requested),
      paidAmountCents: input.paid === null ? null : moneyCentsToApi(input.paid),
      remainingAmountCents: remaining === null ? null : moneyCentsToApi(remaining),
      status: input.status,
      statusLabel: this.statusLabel(
        input.status,
        remaining,
        input.pendingRefund ?? false,
        input.pendingEvidence ?? false,
        input.source,
        remainderWithdrawn,
        input.paid,
        input.remainingVoidedAt ?? null
      ),
      pendingRefund: input.pendingRefund ?? false,
      pendingEvidence: input.pendingEvidence ?? false,
      pendingMyAction: input.pendingMyAction ?? false,
      canRecordPayment: input.canRecordPayment ?? false,
      createdAt: input.createdAt.toISOString(),
      updatedAt: input.updatedAt.toISOString(),
      ...(input.extra ?? {})
    };
  }

  private isFormal(row: FundRow) {
    return !(NON_FORMAL_FUND_STATUSES as readonly string[]).includes(row.status);
  }

  private inView(row: FundRow, view: FundView, remainderWithdrawn = false) {
    if (view === "all") return true;
    const allowsPendingEvidence =
      !row.pendingEvidence || (!remainderWithdrawn && isContractPartialWithRemaining(row));
    if (view === "pending_action") {
      const isPayableStatus = [
        "approved_pending_payment",
        "approved_pending_disbursement",
        "partially_disbursed",
        "partially_paid"
      ].includes(row.status);
      return (
        row.pendingMyAction &&
        !row.pendingRefund &&
        allowsPendingEvidence &&
        (!isPayableStatus || (!remainderWithdrawn && row.remainingAmountCents !== "0"))
      );
    }
    if (view === "in_progress") return row.status === "approval_pending";
    if (view === "pending_funds") return !row.pendingRefund && allowsPendingEvidence && !remainderWithdrawn && row.remainingAmountCents !== "0" && ["approved_pending_payment", "approved_pending_disbursement", "partially_disbursed", "partially_paid"].includes(row.status);
    if (view === "partial_payment") return !row.pendingRefund && allowsPendingEvidence && !remainderWithdrawn && row.remainingAmountCents !== "0" && ["partially_paid", "partially_disbursed"].includes(row.status);
    if (view === "pending_refund") return row.pendingRefund;
    if (view === "pending_evidence") return !row.pendingRefund && row.pendingEvidence;
    const isClosedShortOrVoidedContract =
      row.source === "contract_payment" &&
      remainderWithdrawn &&
      ["approved_pending_payment", "partially_paid", "paid"].includes(row.status);
    return (
      !row.pendingRefund &&
      !row.pendingEvidence &&
      row.remainingAmountCents === "0" &&
      (isClosedShortOrVoidedContract ||
        (!remainderWithdrawn &&
          ["paid", "settled", "disbursed", "offset_completed"].includes(row.status)))
    );
  }

  private statusLabel(
    status: string,
    remaining: bigint | null,
    pendingRefund: boolean,
    pendingEvidence: boolean,
    source?: FundSource,
    remainderWithdrawn = false,
    paid: bigint | null = null,
    remainingVoidedAt: Date | null = null
  ) {
    if (pendingRefund) return "待退款处理";
    if (
      pendingEvidence &&
      source === "contract_payment" &&
      status === "partially_paid" &&
      !remainderWithdrawn &&
      remaining !== 0n
    ) {
      return "部分支付（待补凭证）";
    }
    if (pendingEvidence) return "待补凭证";
    if (remainderWithdrawn) {
      const classified = classifyContractPaymentForFundsWorkbench({
        status,
        paidAmountCents: paid,
        remainingWithdrawnCents: 1n,
        remainingVoidedAt
      });
      return classified.statusLabel ?? "余款已撤回";
    }
    if (status === "approval_pending" || status === "in_approval") return "审批中";
    if (status === "withdrawn") return "已撤回";
    if (status === "returned_for_revision") return "退回修改";
    if (status === "approval_rejected") return "审批驳回";
    if (status === "payment_blocked") return "付款受阻";
    if (status === "completed") return "已完成";
    if (remaining === 0n && ["paid", "settled", "disbursed", "offset_completed"].includes(status)) return "已完成";
    if (["partially_paid", "partially_disbursed"].includes(status)) return "部分支付";
    if (["approved_pending_payment", "approved_pending_disbursement"].includes(status)) return "已批待付";
    if (status === "paid") return "已付款";
    if (status === "settled") return "已结清";
    if (status === "disbursed") return "已放款";
    if (status === "offset_completed") return "借款冲销完成";
    return status;
  }

  private source(value?: string): FundSource | undefined {
    if (!value || value === "all") return undefined;
    if ((FUND_SOURCES as readonly string[]).includes(value)) return value as FundSource;
    throw new BadRequestException("资金来源筛选值无效");
  }

  private view(value?: string): FundView {
    if (!value) return "all";
    if ((FUND_VIEWS as readonly string[]).includes(value)) return value as FundView;
    throw new BadRequestException("资金工作台视图值无效");
  }

  private sort(value?: string): FundSort {
    const normalized = value?.trim();
    if (!normalized) return "createdAt:desc";
    if ((FUND_SORTS as readonly string[]).includes(normalized)) {
      return normalized as FundSort;
    }
    throw new BadRequestException("资金工作台排序参数无效");
  }

  private compareRows(left: FundRow, right: FundRow, sort: FundSort): number {
    switch (sort) {
      case "createdAt:asc":
        return left.createdAt.localeCompare(right.createdAt) || left.code.localeCompare(right.code);
      case "createdAt:desc":
        return right.createdAt.localeCompare(left.createdAt) || left.code.localeCompare(right.code);
      case "updatedAt:asc":
        return left.updatedAt.localeCompare(right.updatedAt) || left.code.localeCompare(right.code);
      case "updatedAt:desc":
        return right.updatedAt.localeCompare(left.updatedAt) || left.code.localeCompare(right.code);
      case "amount:asc": {
        const l = BigInt(left.requestedAmountCents);
        const r = BigInt(right.requestedAmountCents);
        return (l < r ? -1 : l > r ? 1 : 0) || left.code.localeCompare(right.code);
      }
      case "amount:desc": {
        const l = BigInt(left.requestedAmountCents);
        const r = BigInt(right.requestedAmountCents);
        return (r < l ? -1 : r > l ? 1 : 0) || left.code.localeCompare(right.code);
      }
      case "priority:asc": {
        const p =
          paymentQueuePriorityRank(left.paymentPriority) -
          paymentQueuePriorityRank(right.paymentPriority);
        return p || left.createdAt.localeCompare(right.createdAt) || left.code.localeCompare(right.code);
      }
    }
  }
}

const FUNDS_PUBLIC_CASH_ROLE_KEY = "public_cash";

function effectiveContractPaymentPayableCents(payment: {
  requestedAmountCents: bigint;
  approvedAmountCents?: bigint | null;
}): bigint {
  return payment.approvedAmountCents ?? payment.requestedAmountCents;
}

function effectiveSpotPaymentPayableCents(payment: {
  companyPaymentAmountCents: bigint;
  canceledCompanyPaymentAmountCents?: bigint | null;
}): bigint {
  const canceled = payment.canceledCompanyPaymentAmountCents ?? 0n;
  return payment.companyPaymentAmountCents > canceled
    ? payment.companyPaymentAmountCents - canceled
    : 0n;
}

function fundsFinanceRoleKey(projectId: string | null | undefined): string {
  return `finance_staff:${projectId ?? "global"}`;
}

function fundsFinanceOrPublicCashRoleKey(projectId: string | null | undefined): string {
  return `finance_or_public_cash:${projectId ?? "global"}`;
}

function isContractPartialWithRemaining(input: {
  source: FundSource;
  status: string;
  remainingAmountCents: string | null;
}): boolean {
  return (
    input.source === "contract_payment" &&
    input.status === "partially_paid" &&
    input.remainingAmountCents !== "0"
  );
}

function resolveFundRowPendingHandlers(input: {
  row: FundRow;
  activeApproval: ActiveApprovalSummary | null;
  roleHolders?: ReadonlyMap<string, string[]>;
  channel: "company" | "public_cash" | "either";
}): Pick<
  FundRow,
  | "currentHandlerNames"
  | "currentHandlerMode"
  | "currentHandlerSubtitle"
  | "myApprovalTurnState"
  | "nodesAheadCount"
  | "myUpcomingNodeName"
> {
  const { row, activeApproval, roleHolders, channel } = input;
  const projectId = row.project?.id ?? null;
  const financeHolders = roleHolders?.get(fundsFinanceRoleKey(projectId)) ?? [];
  const handlerName = row.handlerName?.trim() || "";

  if (row.pendingRefund) {
    const names = handlerName ? [handlerName] : financeHolders;
    return {
      currentHandlerNames: names,
      currentHandlerMode: names.length > 1 ? "any" : "single",
      currentHandlerSubtitle: "待退款处理"
    };
  }
  if (row.pendingEvidence && !isContractPartialWithRemaining(row)) {
    const names = financeHolders.length ? financeHolders : (handlerName ? [handlerName] : []);
    return {
      currentHandlerNames: names,
      currentHandlerMode: names.length > 1 ? "any" : "single",
      currentHandlerSubtitle: "待补凭证"
    };
  }
  if (row.status === "approval_pending") {
    if (activeApproval) {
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
    return {
      currentHandlerNames: [],
      currentHandlerMode: "single",
      currentHandlerSubtitle: "审批中"
    };
  }
  if (
    row.remainingAmountCents !== "0" &&
    [
      "approved_pending_payment",
      "partially_paid",
      "approved_pending_disbursement",
      "partially_disbursed"
    ].includes(row.status)
  ) {
    const isPartial = row.status === "partially_paid" || row.status === "partially_disbursed";
    const isLoan = row.source === "loan_disbursement";
    const holders =
      channel === "public_cash"
        ? (roleHolders?.get(FUNDS_PUBLIC_CASH_ROLE_KEY) ?? [])
        : channel === "either"
          ? (roleHolders?.get(fundsFinanceOrPublicCashRoleKey(projectId)) ?? [])
          : financeHolders;
    const baseSubtitle =
      channel === "public_cash"
        ? isLoan
          ? (isPartial ? "待公共现金保管人继续放款" : "待公共现金保管人放款")
          : (isPartial ? "待公共现金保管人继续付款" : "待公共现金保管人付款")
        : channel === "either"
          ? (isPartial ? "待财务/综合部继续付款" : "待财务/综合部付款")
          : isLoan
            ? (isPartial ? "待出纳继续放款" : "待出纳放款")
            : (isPartial ? "待出纳继续付款" : "待出纳付款");
    const subtitle = row.pendingEvidence ? `${baseSubtitle}（待补凭证）` : baseSubtitle;
    return {
      currentHandlerNames: holders,
      currentHandlerMode: holders.length > 1 ? "any" : "single",
      currentHandlerSubtitle: subtitle
    };
  }
  return {};
}

function fundSourceEnabled(
  candidate: FundSource,
  source: FundSource | undefined,
  view: FundView
): boolean {
  if (source && candidate !== source) return false;
  if (view === "pending_refund") {
    return candidate === "spot_procurement_payment";
  }
  if (view === "pending_evidence") {
    return candidate === "contract_payment" || candidate === "spot_procurement_payment";
  }
  if (view === "pending_action") {
    return candidate === "contract_payment" || candidate === "spot_procurement_payment";
  }
  return true;
}

function expenseClaimTypes(
  source: FundSource | undefined,
  view: FundView
): string[] {
  if (view === "pending_refund" || view === "pending_evidence") {
    return [];
  }
  if (source === "expense_reimbursement") return ["reimbursement"];
  if (source === "incidental_expense") return ["incidental_expense"];
  if (source === "loan_disbursement") return ["loan"];
  if (source) return [];
  return ["reimbursement", "incidental_expense", "loan"];
}

function fundStatusWhere(view: FundView): string | { in?: string[]; notIn?: string[] } {
  if (view === "in_progress") return "approval_pending";
  if (view === "pending_funds") {
    return { in: [
      "approved_pending_payment",
      "approved_pending_disbursement",
      "partially_disbursed",
      "partially_paid"
    ] };
  }
  if (view === "partial_payment") {
    return { in: ["partially_paid", "partially_disbursed"] };
  }
  if (view === "completed") {
    return { in: ["paid", "settled", "disbursed", "offset_completed"] };
  }
  return { notIn: [...NON_FORMAL_FUND_STATUSES] };
}

async function resolveFundsWorkbenchScopeInTransaction(
  tx: Prisma.TransactionClient,
  actorUserId: string,
  visibleProjectIds: string[]
): Promise<{ canReadGlobalNullProject: boolean; scopedProjectIds: string[] }> {
  const globalPositions = await tx.userPosition.findMany({
    where: { userId: actorUserId, projectId: null },
    select: { positionId: true }
  });
  const globalPositionIds = [...new Set(globalPositions.map((row) => row.positionId))];
  const globalPositionRows = globalPositionIds.length
    ? await tx.position.findMany({
        where: { id: { in: globalPositionIds } },
        select: { id: true, key: true }
      })
    : [];
  const hasGlobalFundsRole = globalPositionRows.some((row) =>
    FUNDS_WORKBENCH_READ_ROLES.has(row.key as RoleKey)
  );
  if (hasGlobalFundsRole) {
    return {
      canReadGlobalNullProject: true,
      scopedProjectIds: visibleProjectIds
    };
  }

  if (visibleProjectIds.length === 0) {
    return {
      canReadGlobalNullProject: false,
      scopedProjectIds: []
    };
  }

  const authorizedProjectIds = new Set<string>();
  const projectPositionRows: Array<{ positionId: string; projectId: string | null }> = [];
  for (let index = 0; index < visibleProjectIds.length; index += DATABASE_IN_BATCH_SIZE) {
    const batch = visibleProjectIds.slice(index, index + DATABASE_IN_BATCH_SIZE);
    const [positionsBatch, membersBatch] = await Promise.all([
      tx.userPosition.findMany({
        where: { userId: actorUserId, projectId: { in: batch } },
        select: { positionId: true, projectId: true }
      }),
      tx.projectMember.findMany({
        where: { userId: actorUserId, projectId: { in: batch } },
        select: { projectId: true, positionKey: true }
      })
    ]);
    projectPositionRows.push(...positionsBatch);
    for (const member of membersBatch) {
      if (FUNDS_WORKBENCH_READ_ROLES.has(member.positionKey as RoleKey)) {
        authorizedProjectIds.add(member.projectId);
      }
    }
  }

  const projectPositionIds = [...new Set(projectPositionRows.map((row) => row.positionId))];
  if (projectPositionIds.length > 0) {
    const positions = await tx.position.findMany({
      where: { id: { in: projectPositionIds } },
      select: { id: true, key: true }
    });
    const positionKeyById = new Map(positions.map((row) => [row.id, row.key as RoleKey]));
    for (const row of projectPositionRows) {
      const key = positionKeyById.get(row.positionId);
      if (row.projectId && key && FUNDS_WORKBENCH_READ_ROLES.has(key)) {
        authorizedProjectIds.add(row.projectId);
      }
    }
  }

  return {
    canReadGlobalNullProject: false,
    scopedProjectIds: visibleProjectIds.filter((projectId) => authorizedProjectIds.has(projectId))
  };
}

async function countFundsViewsInTransaction(
  tx: Prisma.TransactionClient,
  projectIds: string[],
  includeGlobalNullProject: boolean,
  source: FundSource | undefined,
  pendingContractPaymentIds: ReadonlySet<string>,
  pendingSpotPaymentIds: ReadonlySet<string>,
  pendingExpenseClaimIds: ReadonlySet<string>,
  moneyComplete: boolean,
  sourceReferenceTotals: Array<{
    sourceReferenceId: string;
    confirmedProjectOutflowCents: string;
  }>,
  budget: FundsQueryBudget
): Promise<{
  viewCounts: Record<FundView, number>;
  sourceCounts: Record<FundSource, number>;
} | null> {
  const outflowIds: string[] = [];
  const outflowPaidCents: bigint[] = [];
  if (moneyComplete) {
    for (const entry of sourceReferenceTotals) {
      const paid = BigInt(entry.confirmedProjectOutflowCents);
      if (paid === 0n) continue;
      outflowIds.push(entry.sourceReferenceId);
      outflowPaidCents.push(paid);
    }
  }
  const projectedOutflowsCte = outflowIds.length
    ? Prisma.sql`
      SELECT id, "paidCents"
      FROM unnest(${outflowIds}::text[], ${outflowPaidCents}::bigint[]) AS value(
        id,
        "paidCents"
      )
    `
    : Prisma.sql`SELECT NULL::text AS id, 0::bigint AS "paidCents" WHERE FALSE`;
  const pendingContractSql = pendingContractPaymentIds.size
    ? Prisma.sql`payment.id IN (${Prisma.join([...pendingContractPaymentIds])})`
    : Prisma.sql`FALSE`;
  const pendingSpotSql = pendingSpotPaymentIds.size
    ? Prisma.sql`payment.id IN (${Prisma.join([...pendingSpotPaymentIds])})`
    : Prisma.sql`FALSE`;
  const pendingExpenseSql = pendingExpenseClaimIds.size
    ? Prisma.sql`claim.id IN (${Prisma.join([...pendingExpenseClaimIds])})`
    : Prisma.sql`FALSE`;
  const selectedSourceSql = source
    ? Prisma.sql`source = ${source}`
    : Prisma.sql`TRUE`;
  const allowsPendingEvidenceSql = Prisma.sql`(
    NOT "pendingEvidence"
    OR (
      source = 'contract_payment'
      AND status = 'partially_paid'
      AND NOT "remainderWithdrawn"
      AND remaining IS DISTINCT FROM 0
    )
  )`;
  const expenseProjectScopeSql = includeGlobalNullProject
    ? projectIds.length
      ? Prisma.sql`(claim."projectId" IS NULL OR claim."projectId" IN (${Prisma.join(projectIds)}))`
      : Prisma.sql`claim."projectId" IS NULL`
    : projectIds.length
      ? Prisma.sql`claim."projectId" IN (${Prisma.join(projectIds)})`
      : Prisma.sql`FALSE`;
  const rows = await tx.$queryRaw<Array<Record<FundView | FundSource, bigint>>>(Prisma.sql`
    WITH projected_outflows AS (
      ${projectedOutflowsCte}
    ), ranked_refund_payments AS (
      SELECT
        payment.id,
        payment."procurementId",
        payment."procurementVersionId",
        ROW_NUMBER() OVER (
          PARTITION BY payment."procurementId", payment."procurementVersionId"
          ORDER BY
            CASE
              WHEN payment.status IN ('partially_paid', 'paid', 'settled') THEN 2
              WHEN payment.status IN ('voided', 'invalidated') THEN 0
              ELSE 1
            END DESC,
            payment."createdAt" DESC,
            payment.id DESC
        ) AS rank
      FROM "SpotProcurementPayment" AS payment
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
    ), refund_payments AS (
      SELECT ranked.id
      FROM ranked_refund_payments AS ranked
      WHERE ranked.rank = 1
        AND EXISTS (
          SELECT 1
          FROM "SpotProcurementDiscrepancy" AS discrepancy
          WHERE discrepancy."procurementId" = ranked."procurementId"
            AND discrepancy."procurementVersionId" = ranked."procurementVersionId"
            AND discrepancy.status = 'awaiting_refund'
            AND discrepancy."resolutionType" = 'full_refund'
            AND discrepancy."invalidatedAt" IS NULL
        )
    ), evidence_payments AS (
      SELECT DISTINCT payment.id
      FROM "SpotProcurementPayment" AS payment
      JOIN "SpotProcurementPaymentExecution" AS execution
        ON execution."paymentId" = payment.id
       AND execution."voidedAt" IS NULL
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
        AND NOT EXISTS (SELECT 1 FROM refund_payments AS refund WHERE refund.id = payment.id)
        AND NOT EXISTS (
          SELECT 1
          FROM "SpotProcurementPaymentExecutionVoucher" AS voucher
          JOIN "FileObject" AS file
            ON file.id = voucher."fileId"
           AND file."storageStatus" = 'active'
          WHERE voucher."paymentExecutionId" = execution.id
        )
        AND (
          EXISTS (
            SELECT 1
            FROM "SpotProcurementPaymentExecutionVoucher" AS voucher
            WHERE voucher."paymentExecutionId" = execution.id
          )
          OR execution."voucherFileId" IS NULL
          OR NOT EXISTS (
            SELECT 1
            FROM "FileObject" AS legacy_file
            WHERE legacy_file.id = execution."voucherFileId"
              AND legacy_file."storageStatus" = 'active'
          )
        )
    ), contract_exec_refunds AS (
      SELECT
        refund."paymentExecutionId",
        SUM(refund."amountCents")::bigint AS "refundedCents"
      FROM "PaymentExecutionRefund" AS refund
      JOIN "PaymentExecution" AS exec ON exec.id = refund."paymentExecutionId"
      JOIN "PaymentRequest" AS payment ON payment.id = exec."paymentRequestId"
      WHERE refund."paymentExecutionId" IS NOT NULL
        AND payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY refund."paymentExecutionId"
    ), contract_exec_corrections AS (
      SELECT DISTINCT ON (corr."paymentExecutionId")
        corr."paymentExecutionId",
        corr."correctedAmountCents"
      FROM "PaymentExecutionCorrection" AS corr
      JOIN "PaymentExecution" AS exec ON exec.id = corr."paymentExecutionId"
      JOIN "PaymentRequest" AS payment ON payment.id = exec."paymentRequestId"
      WHERE corr.status = 'confirmed'
        AND payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      ORDER BY corr."paymentExecutionId", corr."confirmedAt" DESC NULLS LAST, corr."createdAt" DESC, corr.id DESC
    ), contract_exec_net AS (
      SELECT
        exec."paymentRequestId",
        GREATEST(
          SUM(
            GREATEST(
              COALESCE(corr."correctedAmountCents", exec."amountCents") - COALESCE(ref."refundedCents", 0),
              0
            )
          ),
          0
        )::bigint AS "netPaidCents"
      FROM "PaymentExecution" AS exec
      JOIN "PaymentRequest" AS payment ON payment.id = exec."paymentRequestId"
      LEFT JOIN contract_exec_corrections AS corr ON corr."paymentExecutionId" = exec.id
      LEFT JOIN contract_exec_refunds AS ref ON ref."paymentExecutionId" = exec.id
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY exec."paymentRequestId"
    ), spot_exec_refunds AS (
      SELECT
        refund."spotProcurementPaymentExecutionId",
        SUM(refund."amountCents")::bigint AS "refundedCents"
      FROM "PaymentExecutionRefund" AS refund
      JOIN "SpotProcurementPaymentExecution" AS exec
        ON exec.id = refund."spotProcurementPaymentExecutionId"
       AND exec."voidedAt" IS NULL
      JOIN "SpotProcurementPayment" AS payment ON payment.id = exec."paymentId"
      WHERE refund."spotProcurementPaymentExecutionId" IS NOT NULL
        AND payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY refund."spotProcurementPaymentExecutionId"
    ), spot_exec_net AS (
      SELECT
        exec."paymentId",
        GREATEST(
          SUM(GREATEST(exec."amountCents" - COALESCE(ref."refundedCents", 0), 0)),
          0
        )::bigint AS "netPaidCents"
      FROM "SpotProcurementPaymentExecution" AS exec
      JOIN "SpotProcurementPayment" AS payment ON payment.id = exec."paymentId"
      LEFT JOIN spot_exec_refunds AS ref ON ref."spotProcurementPaymentExecutionId" = exec.id
      WHERE exec."voidedAt" IS NULL
        AND payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY exec."paymentId"
    ), expense_exec_refunds AS (
      SELECT
        refund."expenseClaimPaymentExecutionId",
        SUM(refund."amountCents")::bigint AS "refundedCents"
      FROM "PaymentExecutionRefund" AS refund
      JOIN "ExpenseClaimPaymentExecution" AS exec
        ON exec.id = refund."expenseClaimPaymentExecutionId"
       AND exec.status = 'confirmed'
       AND exec."reversedAt" IS NULL
      JOIN "ExpenseClaim" AS claim ON claim.id = exec."expenseClaimId"
      WHERE refund."expenseClaimPaymentExecutionId" IS NOT NULL
        AND ${expenseProjectScopeSql}
        AND claim."claimType" IN ('reimbursement', 'incidental_expense', 'loan')
        AND claim.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY refund."expenseClaimPaymentExecutionId"
    ), expense_claim_refunds AS (
      SELECT
        exec."expenseClaimId",
        SUM(ref."refundedCents")::bigint AS "refundedCents"
      FROM "ExpenseClaimPaymentExecution" AS exec
      JOIN expense_exec_refunds AS ref ON ref."expenseClaimPaymentExecutionId" = exec.id
      WHERE exec.status = 'confirmed'
        AND exec."reversedAt" IS NULL
      GROUP BY exec."expenseClaimId"
    ), expense_exec_net AS (
      SELECT
        exec."expenseClaimId",
        GREATEST(
          SUM(GREATEST(exec."amountCents" - COALESCE(ref."refundedCents", 0), 0)),
          0
        )::bigint AS "netPaidCents"
      FROM "ExpenseClaimPaymentExecution" AS exec
      JOIN "ExpenseClaim" AS claim ON claim.id = exec."expenseClaimId"
      LEFT JOIN expense_exec_refunds AS ref ON ref."expenseClaimPaymentExecutionId" = exec.id
      WHERE exec.status = 'confirmed'
        AND exec."reversedAt" IS NULL
        AND ${expenseProjectScopeSql}
        AND claim."claimType" IN ('reimbursement', 'incidental_expense', 'loan')
        AND claim.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      GROUP BY exec."expenseClaimId"
    ), contract_evidence_payments AS (
      SELECT DISTINCT exec."paymentRequestId" AS id
      FROM "PaymentExecution" AS exec
      JOIN "PaymentRequest" AS payment ON payment.id = exec."paymentRequestId"
      LEFT JOIN contract_exec_corrections AS corr ON corr."paymentExecutionId" = exec.id
      LEFT JOIN contract_exec_refunds AS ref ON ref."paymentExecutionId" = exec.id
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
        AND (COALESCE(corr."correctedAmountCents", exec."amountCents") - COALESCE(ref."refundedCents", 0)) > 0
        AND NOT EXISTS (
          SELECT 1
          FROM "FileObject" AS direct_file
          WHERE direct_file.id = exec."voucherFileId"
            AND direct_file."storageStatus" = 'active'
        )
        AND NOT EXISTS (
          SELECT 1
          FROM "RegisteredPaymentVoucher" AS reg_voucher
          JOIN "FileObject" AS reg_file
            ON reg_file.id = reg_voucher."fileId"
           AND reg_file."storageStatus" = 'active'
          WHERE reg_voucher."executionId" = exec.id
        )
    ), normalized AS (
      SELECT
        'contract_payment'::text AS source,
        payment.status,
        CASE
          WHEN payment."remainingWithdrawnCents" IS NOT NULL THEN 0::bigint
          WHEN COALESCE(payment."approvedAmountCents", payment."requestedAmountCents") <= 0 THEN 0::bigint
          WHEN exec_net."paymentRequestId" IS NOT NULL THEN GREATEST(COALESCE(payment."approvedAmountCents", payment."requestedAmountCents") - exec_net."netPaidCents", 0)
          WHEN payment."paidAmountCents" > 0 THEN GREATEST(COALESCE(payment."approvedAmountCents", payment."requestedAmountCents") - payment."paidAmountCents", 0)
          WHEN ${moneyComplete} THEN GREATEST(COALESCE(payment."approvedAmountCents", payment."requestedAmountCents") - COALESCE(projected."paidCents", 0), 0)
          ELSE NULL
        END AS remaining,
        (payment."remainingWithdrawnCents" IS NOT NULL) AS "remainderWithdrawn",
        FALSE AS "pendingRefund",
        EXISTS (SELECT 1 FROM contract_evidence_payments AS evidence WHERE evidence.id = payment.id) AS "pendingEvidence",
        ((${pendingContractSql}) AND payment."remainingWithdrawnCents" IS NULL) AS "pendingMyAction"
      FROM "PaymentRequest" AS payment
      LEFT JOIN projected_outflows AS projected ON projected.id = payment.id
      LEFT JOIN contract_exec_net AS exec_net ON exec_net."paymentRequestId" = payment.id
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      UNION ALL
      SELECT
        'spot_procurement_payment'::text AS source,
        payment.status,
        CASE
          WHEN GREATEST(payment."companyPaymentAmountCents" - COALESCE(payment."canceledCompanyPaymentAmountCents", 0), 0) = 0 THEN 0::bigint
          WHEN spot_net."paymentId" IS NOT NULL
            THEN GREATEST(
              GREATEST(payment."companyPaymentAmountCents" - COALESCE(payment."canceledCompanyPaymentAmountCents", 0), 0)
              - spot_net."netPaidCents",
              0
            )
          WHEN ${moneyComplete}
            THEN GREATEST(
              GREATEST(payment."companyPaymentAmountCents" - COALESCE(payment."canceledCompanyPaymentAmountCents", 0), 0)
              - COALESCE(projected."paidCents", 0),
              0
            )
          ELSE NULL
        END AS remaining,
        FALSE AS "remainderWithdrawn",
        EXISTS (SELECT 1 FROM refund_payments AS refund WHERE refund.id = payment.id),
        EXISTS (SELECT 1 FROM evidence_payments AS evidence WHERE evidence.id = payment.id),
        (${pendingSpotSql})
      FROM "SpotProcurementPayment" AS payment
      LEFT JOIN projected_outflows AS projected ON projected.id = payment.id
      LEFT JOIN spot_exec_net AS spot_net ON spot_net."paymentId" = payment.id
      WHERE payment."projectId" IN (${Prisma.join(projectIds.length ? projectIds : [""])})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      UNION ALL
      SELECT
        CASE claim."claimType"
          WHEN 'reimbursement' THEN 'expense_reimbursement'
          WHEN 'incidental_expense' THEN 'incidental_expense'
          ELSE 'loan_disbursement'
        END AS source,
        claim.status,
        CASE WHEN claim."projectId" IS NULL AND claim."claimType" IN ('reimbursement', 'incidental_expense', 'loan')
          THEN GREATEST(
            CASE WHEN claim."claimType" = 'loan' THEN claim."requestedAmountCents" - claim."voidedRemainingAmountCents" ELSE claim."companyPayableAmountCents" END
            - GREATEST(
              claim."fundedAmountCents" - CASE WHEN claim."claimType" = 'loan' THEN 0::bigint ELSE COALESCE(exp_ref."refundedCents", 0) END,
              0
            ),
            0
          )
          WHEN claim."claimType" = 'loan' AND claim."loanFundingChannel" = 'public_cash'
          THEN GREATEST(claim."requestedAmountCents" - claim."voidedRemainingAmountCents" - claim."fundedAmountCents", 0)
          WHEN (CASE WHEN claim."claimType" = 'loan' THEN claim."requestedAmountCents" - COALESCE(claim."voidedRemainingAmountCents", 0) ELSE claim."companyPayableAmountCents" END) <= 0
          THEN 0::bigint
          WHEN exp_net."expenseClaimId" IS NOT NULL
          THEN GREATEST(CASE WHEN claim."claimType" = 'loan' THEN claim."requestedAmountCents" - claim."voidedRemainingAmountCents" ELSE claim."companyPayableAmountCents" END - exp_net."netPaidCents", 0)
          WHEN ${moneyComplete} AND claim."projectId" IS NOT NULL
          THEN GREATEST(CASE WHEN claim."claimType" = 'loan' THEN claim."requestedAmountCents" - claim."voidedRemainingAmountCents" ELSE claim."companyPayableAmountCents" END - COALESCE(projected."paidCents", 0), 0)
          ELSE NULL END AS remaining,
        FALSE AS "remainderWithdrawn",
        FALSE,
        FALSE,
        (${pendingExpenseSql})
      FROM "ExpenseClaim" AS claim
      LEFT JOIN projected_outflows AS projected ON projected.id = claim.id
      LEFT JOIN expense_claim_refunds AS exp_ref ON exp_ref."expenseClaimId" = claim.id
      LEFT JOIN expense_exec_net AS exp_net ON exp_net."expenseClaimId" = claim.id
      WHERE ${expenseProjectScopeSql}
        AND claim."claimType" IN ('reimbursement', 'incidental_expense', 'loan')
        AND (
          claim."claimType" = 'loan'
          OR claim."companyPayableAmountCents" > 0
          OR (
            claim.status = 'offset_completed'
            AND COALESCE(claim."voidedRemainingAmountCents", 0) > 0
          )
        )
        AND claim.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
    )
    SELECT
      COUNT(*) FILTER (WHERE ${selectedSourceSql})::bigint AS "all",
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql}
          AND "pendingMyAction" AND NOT "pendingRefund" AND ${allowsPendingEvidenceSql}
          AND (
            status NOT IN (
              'approved_pending_payment', 'approved_pending_disbursement',
              'partially_disbursed', 'partially_paid'
            )
            OR (NOT "remainderWithdrawn" AND remaining IS DISTINCT FROM 0)
          )
      )::bigint AS pending_action,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql} AND status = 'approval_pending'
      )::bigint AS in_progress,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql}
          AND NOT "pendingRefund" AND ${allowsPendingEvidenceSql}
          AND NOT "remainderWithdrawn"
          AND remaining IS DISTINCT FROM 0
          AND status IN (
            'approved_pending_payment', 'approved_pending_disbursement',
            'partially_disbursed', 'partially_paid'
          )
      )::bigint AS pending_funds,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql}
          AND NOT "pendingRefund" AND ${allowsPendingEvidenceSql}
          AND NOT "remainderWithdrawn"
          AND remaining IS DISTINCT FROM 0
          AND status IN ('partially_paid', 'partially_disbursed')
      )::bigint AS partial_payment,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql} AND "pendingRefund"
      )::bigint AS pending_refund,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql} AND NOT "pendingRefund" AND "pendingEvidence"
      )::bigint AS pending_evidence,
      COUNT(*) FILTER (
        WHERE ${selectedSourceSql}
          AND NOT "pendingRefund" AND NOT "pendingEvidence"
          AND remaining = 0
          AND (
            (
              NOT "remainderWithdrawn"
              AND status IN ('paid', 'settled', 'disbursed', 'offset_completed')
            )
            OR (
              source = 'contract_payment'
              AND "remainderWithdrawn"
              AND status IN ('approved_pending_payment', 'partially_paid', 'paid')
            )
          )
      )::bigint AS completed,
      COUNT(*) FILTER (WHERE source = 'contract_payment')::bigint AS contract_payment,
      COUNT(*) FILTER (WHERE source = 'spot_procurement_payment')::bigint AS spot_procurement_payment,
      COUNT(*) FILTER (WHERE source = 'expense_reimbursement')::bigint AS expense_reimbursement,
      COUNT(*) FILTER (WHERE source = 'incidental_expense')::bigint AS incidental_expense,
      COUNT(*) FILTER (WHERE source = 'loan_disbursement')::bigint AS loan_disbursement
    FROM normalized
  `);
  budget.consume(rows.length);
  const row = rows[0];
  if (!row) return null;
  const sourceCounts = Object.fromEntries(FUND_SOURCES.map((fundSource) => [
    fundSource,
    Number(row[fundSource] ?? 0n)
  ])) as Record<FundSource, number>;
  budget.ensureFormalTotalWithinBudget(
    Object.values(sourceCounts).reduce((total, count) => total + count, 0)
  );
  return {
    viewCounts: Object.fromEntries(FUND_VIEWS.map((fundView) => [
      fundView,
      Number(row[fundView] ?? 0n)
    ])) as Record<FundView, number>,
    sourceCounts
  };
}

async function readNarrowSpotPaymentIds(
  tx: Prisma.TransactionClient,
  view: FundView,
  projectIds: string[],
  budget: FundsQueryBudget
): Promise<{
  paymentIds: Set<string>;
  refundPaymentIds: Set<string>;
  evidencePaymentIds: Set<string>;
} | null> {
  if (view !== "pending_refund" && view !== "pending_evidence") return null;
  if (!projectIds.length) {
    return {
      paymentIds: new Set(),
      refundPaymentIds: new Set(),
      evidencePaymentIds: new Set()
    };
  }
  const refundRows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    WITH ranked_payments AS (
      SELECT
        payment.id,
        payment."procurementId",
        payment."procurementVersionId",
        ROW_NUMBER() OVER (
          PARTITION BY payment."procurementId", payment."procurementVersionId"
          ORDER BY
            CASE
              WHEN payment.status IN ('partially_paid', 'paid', 'settled') THEN 2
              WHEN payment.status IN ('voided', 'invalidated') THEN 0
              ELSE 1
            END DESC,
            payment."createdAt" DESC,
            payment.id DESC
        ) AS rank
      FROM "SpotProcurementPayment" AS payment
      WHERE payment."projectId" IN (${Prisma.join(projectIds)})
        AND payment."invalidatedAt" IS NULL
        AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
    )
    SELECT ranked.id
    FROM ranked_payments AS ranked
    WHERE ranked.rank = 1
      AND EXISTS (
        SELECT 1
        FROM "SpotProcurementDiscrepancy" AS discrepancy
        WHERE discrepancy."procurementId" = ranked."procurementId"
          AND discrepancy."procurementVersionId" = ranked."procurementVersionId"
          AND discrepancy.status = 'awaiting_refund'
          AND discrepancy."resolutionType" = 'full_refund'
          AND discrepancy."invalidatedAt" IS NULL
      )
    ORDER BY ranked.id ASC
    LIMIT ${budget.remaining() + 1}
  `);
  budget.consume(refundRows.length);
  const refundPaymentIds = new Set(refundRows.map((row) => row.id));
  if (view === "pending_refund") {
    return {
      paymentIds: refundPaymentIds,
      refundPaymentIds,
      evidencePaymentIds: new Set()
    };
  }
  const evidenceRows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT DISTINCT payment.id
    FROM "SpotProcurementPayment" AS payment
    JOIN "SpotProcurementPaymentExecution" AS execution
      ON execution."paymentId" = payment.id
     AND execution."voidedAt" IS NULL
    WHERE payment."projectId" IN (${Prisma.join(projectIds)})
      AND payment."invalidatedAt" IS NULL
      AND payment.status NOT IN (${Prisma.join([...NON_FORMAL_FUND_STATUSES])})
      ${refundPaymentIds.size
        ? Prisma.sql`AND payment.id NOT IN (${Prisma.join([...refundPaymentIds])})`
        : Prisma.empty}
      AND NOT EXISTS (
        SELECT 1
        FROM "SpotProcurementPaymentExecutionVoucher" AS voucher
        JOIN "FileObject" AS file
          ON file.id = voucher."fileId"
         AND file."storageStatus" = 'active'
        WHERE voucher."paymentExecutionId" = execution.id
      )
      AND (
        EXISTS (
          SELECT 1
          FROM "SpotProcurementPaymentExecutionVoucher" AS voucher
          WHERE voucher."paymentExecutionId" = execution.id
        )
        OR execution."voucherFileId" IS NULL
        OR NOT EXISTS (
          SELECT 1
          FROM "FileObject" AS legacy_file
          WHERE legacy_file.id = execution."voucherFileId"
            AND legacy_file."storageStatus" = 'active'
        )
      )
    ORDER BY payment.id ASC
    LIMIT ${budget.remaining() + 1}
  `);
  budget.consume(evidenceRows.length);
  const evidencePaymentIds = new Set(evidenceRows.map((row) => row.id));
  return {
    paymentIds: evidencePaymentIds,
    refundPaymentIds,
    evidencePaymentIds
  };
}

async function collectFundsInBatches<T, R>(
  values: readonly T[],
  budget: FundsQueryBudget,
  read: (batch: T[], batchIndex: number, remaining: number) => Promise<R[]>
): Promise<R[]> {
  const result: R[] = [];
  for (let index = 0; index < values.length; index += DATABASE_IN_BATCH_SIZE) {
    const page = await read(
      values.slice(index, index + DATABASE_IN_BATCH_SIZE),
      index / DATABASE_IN_BATCH_SIZE,
      budget.remaining()
    );
    budget.consume(page.length);
    result.push(...page);
  }
  return result;
}

class FundsQueryBudget implements FundsPendingReadBudget {
  private used = 0;

  remaining(): number {
    return FUND_QUERY_ROW_BUDGET - this.used;
  }

  consume(rowCount: number): void {
    if (rowCount > this.remaining()) {
      throw new PayloadTooLargeException(
        "资金工作台读取记录超出安全预算，请收窄视图或来源筛选"
      );
    }
    this.used += rowCount;
  }

  ensureFormalTotalWithinBudget(rowCount: number): void {
    if (rowCount > FUND_QUERY_ROW_BUDGET) {
      throw new PayloadTooLargeException(
        "资金工作台正式来源记录超出安全预算，请收窄可见项目范围"
      );
    }
  }
}
