import {
  buildPaymentAdvanceContributorKey,
  chinaDateOnly,
  evaluateOutboundLoanOverdue,
  evaluateOutboundLoanOverdueFromOrigins,
  parseContributorKey,
  parseOutboundLoanCounterpartyKey,
  paymentAdvanceCentsToYuan,
  projectContributorRollingPrincipal,
  projectOutboundLoanRollingLedger,
  tryBuildContributorKey,
  tryBuildEmployeeLoanBorrowerKey,
  type ContributorRollingPrincipalLedger,
  type EmployeeLoanBorrowerKind,
  type OutboundLoanBorrowerKind,
  type OutboundLoanFundingChannel,
  type OutboundLoanOriginAllocation,
  type OutboundLoanOriginInput,
  type OutboundLoanOriginKind,
  type OutboundLoanOverdueStatus,
  type OutboundLoanReductionInput,
  type OutboundLoanRollingLedger,
  type OutboundLoanWriteOffInput,
  type PrincipalContributorKind,
  type RollingPrincipalBackfillInput,
  type RollingPrincipalFormalApplicationInput,
  type RollingPrincipalOriginInput
} from "@jiangkong/shared-domain";
import { ForbiddenException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { summarizeCompanyTransfers } from "../company-transfer/company-transfer-summary";
import {
  registeredExecutionTotals,
  TRANSFER_LABELS,
  transferTotals
} from "../company-transfer/company-transfer.domain";
import { PrismaService } from "../database/prisma.service";
import {
  filterVisibleDraftRecords,
  withDraftOwnerOnlyWhere
} from "../common/draft-visibility";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { currentFundCompanyRoles } from "../fund-account/fund-account-duty";
import { loadActiveApprovalSummaries } from "../approval/active-approval-summary";
import {
  resolveRoleHolderNamesBatch,
  type PendingHandlerFields,
  type PendingHandlerMode,
  type RoleHolderLookupRequest
} from "../approval/pending-handler-display";
import {
  OUTBOUND_LOAN_BUSINESS_TYPE,
  OUTBOUND_LOAN_LEDGER_READ_ROLES,
  OUTBOUND_LOAN_STATUS_LABELS
} from "../outbound-loan/outbound-loan-policy";
import type { OutboundLoanStatus } from "../outbound-loan/outbound-loan.dto";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";
import type {
  LoanLedgerCompanyTransfersQueryDto,
  LoanLedgerEmployeeLoansQueryDto,
  LoanLedgerInboundQueryDto,
  LoanLedgerOutboundQueryDto
} from "./loan-ledger.dto";

type Tx = Prisma.TransactionClient;

export const INTERNAL_TRANSFER_ISOLATION_NOTICE =
  "我方旗下公司间内部借款调剂及我方公司内部垫资/代付（左右口袋往来），独立隔离展示，绝不计入上方对外应收借款总额或对外应付借入总额。";

export type BilateralNetDiffDirection = "receivable" | "payable" | "balanced";

export interface LoanLedgerBilateralMatch {
  counterpartyKey: string;
  counterpartyKind: OutboundLoanBorrowerKind;
  counterpartyName: string;
  outboundNetRemainingYuan: string;
  inboundNetRemainingYuan: string;
  inboundFormalReservedYuan: string;
  inboundAvailableForOffsetYuan: string;
  maxBilateralOffsetYuan: string;
  referenceNetDiffYuan: string;
  signedNetDiffYuan: string;
  netDiffDirection: BilateralNetDiffDirection;
  netDiffDirectionLabel: string;
  canCreateBilateralOffset: boolean;
}

interface OutboundBorrowerMeta {
  borrowerKind: OutboundLoanBorrowerKind;
  borrowerName: string;
  borrowerBusinessPartyId: string | null;
  borrowerUserId: string | null;
}

interface OutboundSnapshot {
  asOfDate: string;
  ledgersByCounterpartyKey: Map<string, OutboundLoanRollingLedger>;
  metaByCounterpartyKey: Map<string, OutboundBorrowerMeta>;
  originsByLoanId: Map<string, OutboundLoanOriginAllocation[]>;
  overdueByLoanId: Map<string, OutboundLoanOverdueStatus & { remainingPrincipalYuan: string }>;
  totals: {
    borrowerCount: number;
    outstandingBorrowerCount: number;
    totalPrincipalYuan: string;
    totalConfirmedWriteOffYuan: string;
    totalPendingWriteOffYuan: string;
    totalCollectiblePrincipalYuan: string;
    totalConfirmedRepaymentYuan: string;
    totalConfirmedContractOffsetYuan: string;
    totalConfirmedBilateralOffsetYuan: string;
    totalAllocatedReductionYuan: string;
    netRemainingPrincipalYuan: string;
    excessReceivedYuan: string;
    overdueCount: number;
    overdueOriginCount: number;
    overdueAmountYuan: string;
  };
}

interface InboundContributorMeta {
  contributorKind: PrincipalContributorKind;
  contributorName: string;
  contributorId: string | null;
}

interface InboundContributorBreakdown {
  pureBackfillConfirmedYuan: string;
  pureBackfillConfirmedCount: number;
  pureBilateralConfirmedYuan: string;
  pureBilateralConfirmedCount: number;
  pendingBilateralOffsetYuan: string;
  pendingBilateralOffsetCount: number;
}

export interface InboundTotalsSummary {
  contributorCount: number;
  outstandingContributorCount: number;
  totalPrincipalYuan: string;
  totalFormalPaidYuan: string;
  totalFormalReservedYuan: string;
  totalFormalOccupiedYuan: string;
  totalBackfillRepaidYuan: string;
  totalBilateralOffsetYuan: string;
  totalBackfillAllocatedYuan: string;
  pendingBackfillYuan: string;
  pendingBilateralOffsetYuan: string;
  excessRepaidYuan: string;
  netRemainingPrincipalYuan: string;
  totalAvailableForFormalApplyYuan: string;
}

export interface InternalCompanyAdvanceSummary extends InboundTotalsSummary {
  excludedFromExternalTotals: true;
}

interface InboundSnapshot {
  ledgersByContributorKey: Map<string, ContributorRollingPrincipalLedger>;
  metaByContributorKey: Map<string, InboundContributorMeta>;
  breakdownByContributorKey: Map<string, InboundContributorBreakdown>;
  totals: InboundTotalsSummary;
  internalCompanyLedgersByContributorKey: Map<string, ContributorRollingPrincipalLedger>;
  internalCompanyMetaByContributorKey: Map<string, InboundContributorMeta>;
  internalCompanyBreakdownByContributorKey: Map<string, InboundContributorBreakdown>;
  internalCompanyTotals: InternalCompanyAdvanceSummary;
}

export interface EmployeeLoanClaimBrief {
  id: string;
  code: string;
  status: string;
  requestedAmountYuan: string;
  fundedAmountYuan: string;
  expectedClearanceOn: string | null;
  reason: string;
  detailRoute: string;
}

export interface EmployeeLoanItem {
  loanAccountId: string;
  userId: string | null;
  borrowerKind: EmployeeLoanBorrowerKind;
  borrowerKey: string;
  borrowerPhone: string | null;
  employeeName: string;
  scopeKey: string;
  scopeType: "project" | "company_general";
  projectId: string | null;
  projectName: string;
  companyEntityId: string | null;
  companyEntityName: string | null;
  fundedAmountYuan: string;
  offsetAmountYuan: string;
  repaidAmountYuan: string;
  reservedOffsetAmountYuan: string;
  balanceAmountYuan: string;
  expectedClearanceOn: string | null;
  isOverdue: boolean;
  overdueDays: number;
  claimCount: number;
  latestClaimId: string | null;
  latestClaimCode: string | null;
  latestClaimStatus: string | null;
  detailRoute: string;
  claims: EmployeeLoanClaimBrief[];
  updatedAt: string;
}

interface EmployeeLoanSnapshot {
  asOfDate: string;
  items: EmployeeLoanItem[];
  totals: {
    accountCount: number;
    outstandingCount: number;
    totalFundedYuan: string;
    totalOffsetYuan: string;
    totalRepaidYuan: string;
    totalReservedOffsetYuan: string;
    totalBalanceYuan: string;
  };
}

export interface CompanyTransferLoanItem {
  id: string;
  code: string;
  kind: "loan" | "repayment";
  kindLabel: string;
  protocolVersion: number;
  status: string;
  statusLabel: string;
  sourceCompanyId: string;
  sourceCompanyName: string;
  destinationCompanyId: string;
  destinationCompanyName: string;
  repaymentDebtorCompanyId: string | null;
  repaymentDebtorCompanyName: string | null;
  sourceProjectId: string | null;
  sourceProjectName: string;
  destinationProjectId: string | null;
  destinationProjectName: string;
  originalTransferId: string | null;
  originalTransferCode: string | null;
  isLoanRepayment: boolean;
  amountYuan: string;
  sentYuan: string;
  receivedYuan: string;
  returnedYuan: string;
  netReceivedYuan: string;
  inTransitYuan: string;
  repaidAgainstLoanYuan: string | null;
  remainingLoanYuan: string | null;
  reason: string;
  excludedFromExternalTotals: true;
  detailRoute: string;
  createdAt: string;
  currentHandlerNames?: string[];
  currentHandlerMode?: PendingHandlerMode;
  currentHandlerSubtitle?: string;
  myApprovalTurnState?: "current" | "upcoming" | "none";
  nodesAheadCount?: number | null;
  myUpcomingNodeName?: string | null;
}

interface CompanyTransferLoanSnapshot {
  summary: {
    excludedFromExternalTotals: true;
    isolationNotice: string;
    netOutstandingBalanceYuan: string;
    totalLoanedYuan: string;
    totalRepaidYuan: string;
    inTransitYuan: string;
    loanRecordCount: number;
    repaymentRecordCount: number;
    totalRecordCount: number;
    outstandingLoanCount: number;
  };
  companyBalances: Array<{
    companyId: string;
    companyName: string;
    projectId: string | null;
    projectName: string;
    receivableYuan: string;
    payableYuan: string;
    inTransitYuan: string;
  }>;
  items: CompanyTransferLoanItem[];
}

function centsToYuan(cents: bigint | string | number): string {
  return new RegisteredBalanceDecimal(cents.toString()).div(100).toFixed(4);
}

function readSnapshotName(snapshot: Prisma.JsonValue | undefined | null): string | null {
  return snapshot &&
    typeof snapshot === "object" &&
    !Array.isArray(snapshot) &&
    typeof (snapshot as Record<string, unknown>).name === "string" &&
    ((snapshot as Record<string, unknown>).name as string).trim()
    ? ((snapshot as Record<string, unknown>).name as string).trim()
    : null;
}

function formatAccountDisplayName(
  account:
    | {
        kind: string;
        scopeKey: string;
        company?: { name: string } | null;
      }
    | null
    | undefined
): string | null {
  if (!account) return null;
  return account.kind === "public_cash" ? "公共现金" : account.company?.name ?? account.scopeKey;
}

function readFrozenPartyName(
  frozenParties: Prisma.JsonValue | null | undefined,
  side: "source" | "destination" | "debtor"
): string | null {
  if (!frozenParties || typeof frozenParties !== "object" || Array.isArray(frozenParties)) {
    return null;
  }
  const sideObj = (frozenParties as Record<string, unknown>)[side];
  if (!sideObj || typeof sideObj !== "object" || Array.isArray(sideObj)) {
    return null;
  }
  const name = (sideObj as Record<string, unknown>).name;
  return typeof name === "string" && name.trim() ? name.trim() : null;
}

function outboundLoanDetailRoute(entryMode: string, loanId: string): string {
  const encoded = encodeURIComponent(loanId);
  return entryMode === "backfill"
    ? `/借款总台账/补录已出借/${encoded}`
    : `/借款总台账/对外出借/${encoded}`;
}

function companyTransferStatusLabel(params: {
  status: string;
  protocolVersion: number;
  amountCents: bigint;
  sentCents: bigint;
  returnedCents: bigint;
  inTransitCents: bigint;
  v2ConfirmedCents: bigint;
  voidedRemainingAmountCents?: bigint | null;
  requiresParallelRepaymentApproval: boolean;
}): string {
  const isV2 = params.protocolVersion === 2;
  const voided = params.voidedRemainingAmountCents ?? 0n;
  if (params.status === "approved") {
    if (isV2) {
      if (voided > 0n) {
        return params.v2ConfirmedCents > 0n
          ? "已按实结清（余款已作废）"
          : "已整单作废（未付）";
      }
      return params.v2ConfirmedCents === params.amountCents
        ? "执行完成"
        : params.v2ConfirmedCents > 0n
          ? "部分执行"
          : "已批准待出纳转账";
    }
    if (params.inTransitCents > 0n) return "已出款待到账";
    if (params.sentCents === params.amountCents) {
      return params.returnedCents === params.sentCents ? "款项已退回" : "执行完成";
    }
    return params.sentCents > 0n ? "部分执行" : "已批准待出款";
  }
  if (params.status === "submitted") {
    return isV2
      ? "待财务主管与领导多人审批"
      : params.requiresParallelRepaymentApproval
        ? "待多人审批"
        : "待董事长或总经理任一人审批";
  }
  if (params.status === "draft") return "草稿";
  if (params.status === "abandoned") {
    return voided > 0n ? "已整单作废（未付）" : "已放弃";
  }
  if (params.status === "rejected") return "已退回";
  if (params.status === "withdrawn") return "已撤回";
  return "处理中";
}

@Injectable()
export class LoanLedgerService {
  constructor(private readonly prisma: PrismaService) {}

  private async assertLedgerReadAccess(tx: Tx, actorId: string): Promise<void> {
    const roles = await currentFundCompanyRoles(tx, actorId);
    if (!roles.some((role) => OUTBOUND_LOAN_LEDGER_READ_ROLES.includes(role))) {
      throw new ForbiddenException("当前账号无权查看统一借款总台账");
    }
  }

  async summary(actorId: string, options?: { asOf?: Date | string }) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.assertLedgerReadAccess(tx, actorId);
      const asOfDate = chinaDateOnly(options?.asOf ?? new Date());

      const [outbound, employeeLoans, inbound, companyTransfers] = await Promise.all([
        this.loadOutboundSnapshot(tx, asOfDate),
        this.loadEmployeeLoanSnapshot(tx, asOfDate),
        this.loadInboundSnapshot(tx),
        this.loadCompanyTransferLoanSnapshot(tx, actorId)
      ]);

      const bilateralMatches = this.buildBilateralMatches(outbound, inbound);

      const outboundLoanNetRemainingYuan = outbound.totals.netRemainingPrincipalYuan;
      const employeeLoanBalanceYuan = employeeLoans.totals.totalBalanceYuan;
      const receivableTotalYuan = new RegisteredBalanceDecimal(outboundLoanNetRemainingYuan)
        .plus(employeeLoanBalanceYuan)
        .toFixed(4);

      const inboundAdvanceNetRemainingYuan = inbound.totals.netRemainingPrincipalYuan;
      const payableTotalYuan = inboundAdvanceNetRemainingYuan;

      return {
        asOfDate,
        receivableTotalYuan,
        payableTotalYuan,

        outboundLoanNetRemainingYuan,
        outboundTotalPrincipalYuan: outbound.totals.totalPrincipalYuan,
        outboundConfirmedWriteOffYuan: outbound.totals.totalConfirmedWriteOffYuan,
        outboundPendingWriteOffYuan: outbound.totals.totalPendingWriteOffYuan,
        outboundConfirmedRepaymentYuan: outbound.totals.totalConfirmedRepaymentYuan,
        outboundConfirmedContractOffsetYuan: outbound.totals.totalConfirmedContractOffsetYuan,
        outboundConfirmedBilateralOffsetYuan: outbound.totals.totalConfirmedBilateralOffsetYuan,
        outboundExcessReceivedYuan: outbound.totals.excessReceivedYuan,
        outboundBorrowerCount: outbound.totals.borrowerCount,
        outboundOutstandingBorrowerCount: outbound.totals.outstandingBorrowerCount,
        overdueCount: outbound.totals.overdueCount,
        overdueOriginCount: outbound.totals.overdueOriginCount,
        overdueAmountYuan: outbound.totals.overdueAmountYuan,

        employeeLoanBalanceYuan,
        employeeLoanOutstandingCount: employeeLoans.totals.outstandingCount,
        employeeLoanAccountCount: employeeLoans.totals.accountCount,
        employeeLoanReservedOffsetYuan: employeeLoans.totals.totalReservedOffsetYuan,

        inboundAdvanceNetRemainingYuan,
        inboundTotalPrincipalYuan: inbound.totals.totalPrincipalYuan,
        inboundFormalPaidYuan: inbound.totals.totalFormalPaidYuan,
        inboundFormalReservedYuan: inbound.totals.totalFormalReservedYuan,
        inboundBackfillRepaidYuan: inbound.totals.totalBackfillRepaidYuan,
        inboundBilateralOffsetYuan: inbound.totals.totalBilateralOffsetYuan,
        inboundAvailableForOffsetYuan: inbound.totals.totalAvailableForFormalApplyYuan,
        inboundExcessRepaidYuan: inbound.totals.excessRepaidYuan,
        inboundContributorCount: inbound.totals.contributorCount,
        inboundOutstandingContributorCount: inbound.totals.outstandingContributorCount,

        receivable: {
          totalYuan: receivableTotalYuan,
          outboundLoanNetRemainingYuan,
          overdueCount: outbound.totals.overdueCount,
          overdueOriginCount: outbound.totals.overdueOriginCount,
          overdueAmountYuan: outbound.totals.overdueAmountYuan,
          outboundExcessReceivedYuan: outbound.totals.excessReceivedYuan,
          employeeLoanBalanceYuan,
          employeeLoanOutstandingCount: employeeLoans.totals.outstandingCount,
          employeeLoanReservedOffsetYuan: employeeLoans.totals.totalReservedOffsetYuan
        },
        payable: {
          totalYuan: payableTotalYuan,
          inboundAdvanceNetRemainingYuan,
          inboundFormalReservedYuan: inbound.totals.totalFormalReservedYuan,
          inboundExcessRepaidYuan: inbound.totals.excessRepaidYuan,
          inboundAvailableForOffsetYuan: inbound.totals.totalAvailableForFormalApplyYuan
        },

        companyInternalTransferLoanSummary: companyTransfers.summary,
        internalCompanyAdvanceSummary: inbound.internalCompanyTotals,

        bilateralMatchCount: bilateralMatches.length,
        bilateralMatches
      };
    });
  }

  async outbound(
    actorId: string,
    query: LoanLedgerOutboundQueryDto = {},
    options?: { asOf?: Date | string }
  ) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.assertLedgerReadAccess(tx, actorId);
      const asOfDate = chinaDateOnly(options?.asOf ?? new Date());
      const view = query.view === "by_loan" ? "by_loan" : "by_borrower";
      const keyword = query.keyword?.trim().toLowerCase() ?? "";
      const filterCounterpartyKey = query.counterpartyKey?.trim() || null;
      const filterProjectId = query.projectId?.trim() || null;

      const snapshot = await this.loadOutboundSnapshot(tx, asOfDate);

      if (view === "by_loan") {
        const includeReversed = query.includeReversed === "true";
        const whereConditions: Prisma.OutboundLoanWhereInput[] = [];
        if (query.status) {
          whereConditions.push({ status: query.status });
        } else if (!includeReversed) {
          whereConditions.push({
            status: { notIn: ["reversed", "cancelled", "abandoned"] }
          });
        }
        if (query.entryMode) {
          whereConditions.push({ entryMode: query.entryMode });
        }
        if (filterCounterpartyKey) {
          whereConditions.push({ counterpartyKey: filterCounterpartyKey });
        }
        if (filterProjectId) {
          whereConditions.push({ projectId: filterProjectId });
        }

        const baseWhere: Prisma.OutboundLoanWhereInput = whereConditions.length
          ? { AND: whereConditions }
          : {};
        const rawLoans = await tx.outboundLoan.findMany({
          where: withDraftOwnerOnlyWhere(
            baseWhere as Record<string, unknown>,
            actorId,
            { ownerFields: ["createdByUserId"] }
          ) as Prisma.OutboundLoanWhereInput,
          orderBy: [{ createdAt: "desc" }]
        });
        const loans = filterVisibleDraftRecords(rawLoans, {
          actorUserId: actorId,
          getStatus: (loan) => loan.status,
          getOwnerUserIds: (loan) => [loan.createdByUserId]
        });
        const pendingApprovalLoanIds = loans
          .filter((loan) => loan.status === "approval_pending")
          .map((loan) => loan.id);
        const [activeLoanApprovals, nonApprovalLoanHandlers] = await Promise.all([
          loadActiveApprovalSummaries(tx, OUTBOUND_LOAN_BUSINESS_TYPE, pendingApprovalLoanIds, {
            projectIdByBusinessId: new Map(loans.map((loan) => [loan.id, loan.projectId])),
            prioritizeUserId: actorId
          }),
          resolveRoleHolderNamesBatch(
            tx,
            loans.flatMap<RoleHolderLookupRequest>((loan) => {
              if (
                loan.status === "approved_pending_disbursement" ||
                loan.status === "partially_disbursed"
              ) {
                const isPublicCash =
                  loan.fundingChannel === "public_cash" ||
                  loan.preferredFundingChannel === "public_cash";
                return [{
                  key: loan.id,
                  roleKeys: isPublicCash
                    ? ["comprehensive_director"]
                    : ["finance_staff", "finance_director"],
                  scope: "global"
                }];
              }
              if (loan.status === "pending_review") {
                return [{
                  key: loan.id,
                  roleKeys: ["finance_director"],
                  scope: "global"
                }];
              }
              return [];
            })
          )
        ]);

        let totalLoanAmount = new RegisteredBalanceDecimal(0);
        let totalPrincipal = new RegisteredBalanceDecimal(0);
        let totalConfirmedWriteOff = new RegisteredBalanceDecimal(0);
        let totalPendingWriteOff = new RegisteredBalanceDecimal(0);
        let totalAllocatedReduction = new RegisteredBalanceDecimal(0);
        let totalRemaining = new RegisteredBalanceDecimal(0);
        let overdueCount = 0;
        let overdueAmount = new RegisteredBalanceDecimal(0);

        const items = [];
        for (const loan of loans) {
          if (keyword) {
            const haystack = [
              loan.code,
              loan.borrowerNameSnapshot,
              loan.projectNameSnapshot ?? "公司层面",
              loan.reason,
              loan.counterpartyKey
            ]
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(keyword)) continue;
          }

          const origins = snapshot.originsByLoanId.get(loan.id) ?? [];
          let confirmedPrincipal = new RegisteredBalanceDecimal(0);
          let confirmedWriteOff = new RegisteredBalanceDecimal(0);
          let pendingWriteOff = new RegisteredBalanceDecimal(0);
          let collectiblePrincipal = new RegisteredBalanceDecimal(0);
          let allocatedReduction = new RegisteredBalanceDecimal(0);
          let remainingPrincipal = new RegisteredBalanceDecimal(0);
          let availableForWriteOff = new RegisteredBalanceDecimal(0);

          const originsWithOverdue = origins.map((origin) => {
            confirmedPrincipal = confirmedPrincipal.plus(origin.principalYuan);
            confirmedWriteOff = confirmedWriteOff.plus(origin.confirmedWriteOffYuan);
            pendingWriteOff = pendingWriteOff.plus(origin.pendingWriteOffYuan);
            collectiblePrincipal = collectiblePrincipal.plus(origin.collectiblePrincipalYuan);
            allocatedReduction = allocatedReduction.plus(origin.allocatedReductionYuan);
            remainingPrincipal = remainingPrincipal.plus(origin.remainingPrincipalYuan);
            availableForWriteOff = availableForWriteOff.plus(origin.availableForWriteOffYuan);

            const originOverdue = evaluateOutboundLoanOverdue({
              expectedRepayOn: origin.expectedRepayOn,
              remainingPrincipalYuan: origin.remainingPrincipalYuan,
              asOf: asOfDate
            });
            return { ...origin, overdue: originOverdue };
          });

          const overdue =
            snapshot.overdueByLoanId.get(loan.id) ??
            evaluateOutboundLoanOverdueFromOrigins({
              expectedRepayOn: loan.expectedRepayOn,
              origins,
              asOf: asOfDate
            });

          if (query.overdueOnly === "true" && !overdue.isOverdue) continue;
          if (query.onlyOutstanding === "true" && remainingPrincipal.lte(0)) continue;

          const excludedFromSummaryTotal =
            loan.status === "draft" ||
            loan.status === "abandoned" ||
            loan.status === "cancelled" ||
            loan.status === "reversed" ||
            loan.status === "rejected" ||
            loan.status === "returned" ||
            loan.status === "withdrawn";
          if (!excludedFromSummaryTotal) {
            const rawVoided = (loan as { voidedRemainingYuan?: Prisma.Decimal | string | number | null }).voidedRemainingYuan;
            const voidedRemainingYuan = rawVoided
              ? typeof rawVoided === "object" && "toFixed" in rawVoided
                ? rawVoided.toFixed(4)
                : String(rawVoided)
              : "0";
            const effectiveLoanAmount = new RegisteredBalanceDecimal(
              loan.amountYuan.toFixed(4)
            ).minus(voidedRemainingYuan);
            totalLoanAmount = totalLoanAmount.plus(
              effectiveLoanAmount.gt(0) ? effectiveLoanAmount : 0
            );
          }
          totalPrincipal = totalPrincipal.plus(confirmedPrincipal);
          totalConfirmedWriteOff = totalConfirmedWriteOff.plus(confirmedWriteOff);
          totalPendingWriteOff = totalPendingWriteOff.plus(pendingWriteOff);
          totalAllocatedReduction = totalAllocatedReduction.plus(allocatedReduction);
          totalRemaining = totalRemaining.plus(remainingPrincipal);
          if (overdue.isOverdue) {
            overdueCount += 1;
            overdueAmount = overdueAmount.plus(remainingPrincipal);
          }

          const ledgerSummary = snapshot.ledgersByCounterpartyKey.get(loan.counterpartyKey)?.summary;
          const activeApproval = activeLoanApprovals.get(loan.id);
          let handlerFields: PendingHandlerFields = {};
          if (loan.status === "approval_pending" && activeApproval) {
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
          } else if (
            loan.status === "approved_pending_disbursement" ||
            loan.status === "partially_disbursed"
          ) {
            const holders = nonApprovalLoanHandlers.get(loan.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? "any" : "single",
              currentHandlerSubtitle:
                loan.status === "partially_disbursed" ? "待出纳继续放款" : "待出纳放款"
            };
          } else if (loan.status === "pending_review") {
            const holders = nonApprovalLoanHandlers.get(loan.id) ?? [];
            handlerFields = {
              currentHandlerNames: holders,
              currentHandlerMode: holders.length > 1 ? "any" : "single",
              currentHandlerSubtitle: "待财务主管复核"
            };
          } else if (loan.status === "rejected" || loan.status === "returned") {
            handlerFields = {
              currentHandlerNames: [],
              currentHandlerMode: "single",
              currentHandlerSubtitle: "已驳回待修改"
            };
          }

          items.push({
            id: loan.id,
            code: loan.code,
            entryMode: loan.entryMode,
            status: loan.status,
            statusLabel:
              OUTBOUND_LOAN_STATUS_LABELS[loan.status as OutboundLoanStatus] ?? "处理中",
            ...handlerFields,
            counterpartyKey: loan.counterpartyKey,
            borrowerKind: loan.borrowerKind as OutboundLoanBorrowerKind,
            borrowerName: loan.borrowerNameSnapshot,
            borrowerBusinessPartyId: loan.borrowerBusinessPartyId,
            borrowerUserId: loan.borrowerUserId,
            projectId: loan.projectId,
            projectName: loan.projectNameSnapshot ?? "公司层面",
            amountYuan: loan.amountYuan.toFixed(4),
            disbursedYuan: loan.disbursedYuan.toFixed(4),
            confirmedPrincipalYuan: confirmedPrincipal.toFixed(4),
            confirmedWriteOffYuan: confirmedWriteOff.toFixed(4),
            pendingWriteOffYuan: pendingWriteOff.toFixed(4),
            collectiblePrincipalYuan: collectiblePrincipal.toFixed(4),
            allocatedReductionYuan: allocatedReduction.toFixed(4),
            remainingPrincipalYuan: remainingPrincipal.toFixed(4),
            availableForWriteOffYuan: availableForWriteOff.toFixed(4),
            counterpartyExcessReceivedYuan: ledgerSummary?.excessReceivedYuan ?? "0.0000",
            disbursedOn: loan.disbursedOn,
            expectedRepayOn: loan.expectedRepayOn,
            reason: loan.reason,
            overdue: {
              isOverdue: overdue.isOverdue,
              overdueDays: overdue.overdueDays,
              expectedRepayOn: overdue.expectedRepayOn,
              asOfDate: overdue.asOfDate
            },
            isOverdue: overdue.isOverdue,
            overdueDays: overdue.overdueDays,
            origins: originsWithOverdue,
            detailRoute: outboundLoanDetailRoute(loan.entryMode, loan.id),
            createdAt: loan.createdAt.toISOString()
          });
        }

        items.sort((a, b) => {
          if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
          if (a.overdueDays !== b.overdueDays) return b.overdueDays - a.overdueDays;
          const remDiff = new RegisteredBalanceDecimal(b.remainingPrincipalYuan)
            .minus(a.remainingPrincipalYuan)
            .toNumber();
          if (remDiff !== 0) return remDiff;
          return b.createdAt.localeCompare(a.createdAt);
        });

        return {
          view: "by_loan" as const,
          asOfDate,
          totals: {
            loanCount: items.length,
            totalLoanAmountYuan: totalLoanAmount.toFixed(4),
            totalPrincipalYuan: totalPrincipal.toFixed(4),
            totalConfirmedWriteOffYuan: totalConfirmedWriteOff.toFixed(4),
            totalPendingWriteOffYuan: totalPendingWriteOff.toFixed(4),
            totalAllocatedReductionYuan: totalAllocatedReduction.toFixed(4),
            netRemainingPrincipalYuan: totalRemaining.toFixed(4),
            overdueCount,
            overdueAmountYuan: overdueAmount.toFixed(4)
          },
          items
        };
      }

      // view === "by_borrower"
      const borrowers = [];
      let totalPrincipal = new RegisteredBalanceDecimal(0);
      let totalConfirmedWriteOff = new RegisteredBalanceDecimal(0);
      let totalPendingWriteOff = new RegisteredBalanceDecimal(0);
      let totalConfirmedRepayment = new RegisteredBalanceDecimal(0);
      let totalConfirmedContractOffset = new RegisteredBalanceDecimal(0);
      let totalConfirmedBilateralOffset = new RegisteredBalanceDecimal(0);
      let totalAllocatedReduction = new RegisteredBalanceDecimal(0);
      let totalNetRemaining = new RegisteredBalanceDecimal(0);
      let totalExcessReceived = new RegisteredBalanceDecimal(0);
      let totalOverdueCount = 0;
      let totalOverdueOriginCount = 0;
      let totalOverdueAmount = new RegisteredBalanceDecimal(0);

      for (const [counterpartyKey, ledger] of snapshot.ledgersByCounterpartyKey.entries()) {
        if (filterCounterpartyKey && counterpartyKey !== filterCounterpartyKey) continue;
        const meta = snapshot.metaByCounterpartyKey.get(counterpartyKey);
        const parsed = parseOutboundLoanCounterpartyKey(counterpartyKey);
        const borrowerName =
          meta?.borrowerName ??
          (parsed.borrowerKind === "person" || parsed.borrowerKind === "other"
            ? parsed.value
            : counterpartyKey);

        if (filterProjectId) {
          const hasProject = ledger.origins.some((o) => o.projectId === filterProjectId);
          if (!hasProject) continue;
        }
        if (keyword) {
          const haystack = [
            borrowerName,
            counterpartyKey,
            ...ledger.origins.map((o) => `${o.code ?? ""} ${o.projectName ?? ""}`)
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(keyword)) continue;
        }

        let overdueOriginCount = 0;
        let maxOverdueDays = 0;
        let overdueAmount = new RegisteredBalanceDecimal(0);
        const loanIds = new Set<string>();
        const overdueLoanIds = new Set<string>();

        const originsWithOverdue = ledger.origins.map((origin) => {
          if (origin.loanId) loanIds.add(origin.loanId);
          const overdue = evaluateOutboundLoanOverdue({
            expectedRepayOn: origin.expectedRepayOn,
            remainingPrincipalYuan: origin.remainingPrincipalYuan,
            asOf: asOfDate
          });
          if (overdue.isOverdue) {
            overdueOriginCount += 1;
            if (origin.loanId) overdueLoanIds.add(origin.loanId);
            if (overdue.overdueDays > maxOverdueDays) maxOverdueDays = overdue.overdueDays;
            overdueAmount = overdueAmount.plus(origin.remainingPrincipalYuan);
          }
          const entryMode = origin.originKind === "backfill_loan" ? "backfill" : "approval";
          return {
            ...origin,
            overdue,
            detailRoute: origin.loanId
              ? outboundLoanDetailRoute(entryMode, origin.loanId)
              : "/借款总台账"
          };
        });

        const overdueLoanCount = overdueLoanIds.size;
        const isOverdue = overdueOriginCount > 0;
        const netRemainingDecimal = new RegisteredBalanceDecimal(
          ledger.summary.netRemainingPrincipalYuan
        );
        if (query.overdueOnly === "true" && !isOverdue) continue;
        if (query.onlyOutstanding === "true" && netRemainingDecimal.lte(0)) continue;

        totalPrincipal = totalPrincipal.plus(ledger.summary.totalPrincipalYuan);
        totalConfirmedWriteOff = totalConfirmedWriteOff.plus(
          ledger.summary.totalConfirmedWriteOffYuan
        );
        totalPendingWriteOff = totalPendingWriteOff.plus(ledger.summary.totalPendingWriteOffYuan);
        totalConfirmedRepayment = totalConfirmedRepayment.plus(
          ledger.summary.totalConfirmedRepaymentYuan
        );
        totalConfirmedContractOffset = totalConfirmedContractOffset.plus(
          ledger.summary.totalConfirmedContractOffsetYuan
        );
        totalConfirmedBilateralOffset = totalConfirmedBilateralOffset.plus(
          ledger.summary.totalConfirmedBilateralOffsetYuan
        );
        totalAllocatedReduction = totalAllocatedReduction.plus(
          ledger.summary.totalAllocatedReductionYuan
        );
        totalNetRemaining = totalNetRemaining.plus(ledger.summary.netRemainingPrincipalYuan);
        totalExcessReceived = totalExcessReceived.plus(ledger.summary.excessReceivedYuan);
        totalOverdueCount += overdueLoanCount;
        totalOverdueOriginCount += overdueOriginCount;
        totalOverdueAmount = totalOverdueAmount.plus(overdueAmount);

        borrowers.push({
          ...ledger.summary,
          borrowerKind: meta?.borrowerKind ?? parsed.borrowerKind,
          borrowerName,
          borrowerBusinessPartyId: meta?.borrowerBusinessPartyId ?? null,
          borrowerUserId: meta?.borrowerUserId ?? null,
          loanCount: loanIds.size,
          isOverdue,
          overdueCount: overdueLoanCount,
          overdueOriginCount,
          maxOverdueDays,
          overdueAmountYuan: overdueAmount.toFixed(4),
          origins: originsWithOverdue
        });
      }

      borrowers.sort((a, b) => {
        if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
        if (a.maxOverdueDays !== b.maxOverdueDays) return b.maxOverdueDays - a.maxOverdueDays;
        const remDiff = new RegisteredBalanceDecimal(b.netRemainingPrincipalYuan)
          .minus(a.netRemainingPrincipalYuan)
          .toNumber();
        if (remDiff !== 0) return remDiff;
        return a.borrowerName.localeCompare(b.borrowerName, "zh");
      });

      return {
        view: "by_borrower" as const,
        asOfDate,
        totals: {
          borrowerCount: borrowers.length,
          totalPrincipalYuan: totalPrincipal.toFixed(4),
          totalConfirmedWriteOffYuan: totalConfirmedWriteOff.toFixed(4),
          totalPendingWriteOffYuan: totalPendingWriteOff.toFixed(4),
          totalConfirmedRepaymentYuan: totalConfirmedRepayment.toFixed(4),
          totalConfirmedContractOffsetYuan: totalConfirmedContractOffset.toFixed(4),
          totalConfirmedBilateralOffsetYuan: totalConfirmedBilateralOffset.toFixed(4),
          totalAllocatedReductionYuan: totalAllocatedReduction.toFixed(4),
          netRemainingPrincipalYuan: totalNetRemaining.toFixed(4),
          excessReceivedYuan: totalExcessReceived.toFixed(4),
          overdueCount: totalOverdueCount,
          overdueOriginCount: totalOverdueOriginCount,
          overdueAmountYuan: totalOverdueAmount.toFixed(4)
        },
        items: borrowers
      };
    });
  }

  async employeeLoans(
    actorId: string,
    query: LoanLedgerEmployeeLoansQueryDto = {},
    options?: { asOf?: Date | string }
  ) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.assertLedgerReadAccess(tx, actorId);
      const asOfDate = chinaDateOnly(options?.asOf ?? new Date());
      const snapshot = await this.loadEmployeeLoanSnapshot(tx, asOfDate);

      const keyword = query.keyword?.trim().toLowerCase() ?? "";
      const filterProjectId = query.projectId?.trim() || null;

      const filtered = snapshot.items.filter((item) => {
        if (filterProjectId && item.projectId !== filterProjectId) return false;
        if (
          query.onlyOutstanding === "true" &&
          new RegisteredBalanceDecimal(item.balanceAmountYuan).lte(0)
        ) {
          return false;
        }
        if (keyword) {
          const haystack = [
            item.employeeName,
            item.borrowerPhone ?? "",
            item.projectName,
            item.companyEntityName ?? "",
            item.latestClaimCode ?? "",
            ...item.claims.map((c) => `${c.code} ${c.reason}`)
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(keyword)) return false;
        }
        return true;
      });

      let totalFunded = new RegisteredBalanceDecimal(0);
      let totalOffset = new RegisteredBalanceDecimal(0);
      let totalRepaid = new RegisteredBalanceDecimal(0);
      let totalReservedOffset = new RegisteredBalanceDecimal(0);
      let totalBalance = new RegisteredBalanceDecimal(0);
      let outstandingCount = 0;

      for (const item of filtered) {
        totalFunded = totalFunded.plus(item.fundedAmountYuan);
        totalOffset = totalOffset.plus(item.offsetAmountYuan);
        totalRepaid = totalRepaid.plus(item.repaidAmountYuan);
        totalReservedOffset = totalReservedOffset.plus(item.reservedOffsetAmountYuan);
        totalBalance = totalBalance.plus(item.balanceAmountYuan);
        if (new RegisteredBalanceDecimal(item.balanceAmountYuan).gt(0)) {
          outstandingCount += 1;
        }
      }

      return {
        asOfDate,
        totals: {
          accountCount: filtered.length,
          outstandingCount,
          totalFundedYuan: totalFunded.toFixed(4),
          totalOffsetYuan: totalOffset.toFixed(4),
          totalRepaidYuan: totalRepaid.toFixed(4),
          totalReservedOffsetYuan: totalReservedOffset.toFixed(4),
          totalBalanceYuan: totalBalance.toFixed(4)
        },
        items: filtered
      };
    });
  }

  private projectInboundBucketItems(
    ledgersByContributorKey: Map<string, ContributorRollingPrincipalLedger>,
    metaByContributorKey: Map<string, InboundContributorMeta>,
    breakdownByContributorKey: Map<string, InboundContributorBreakdown>,
    filters: {
      keyword?: string;
      contributorKey?: string | null;
      companyId?: string | null;
      onlyOutstanding?: boolean;
    }
  ) {
    const keyword = filters.keyword?.trim().toLowerCase() ?? "";
    const filterContributorKey = filters.contributorKey?.trim() || null;
    const filterCompanyId = filters.companyId?.trim() || null;

    let totalPrincipal = new RegisteredBalanceDecimal(0);
    let totalFormalPaid = new RegisteredBalanceDecimal(0);
    let totalFormalReserved = new RegisteredBalanceDecimal(0);
    let totalFormalOccupied = new RegisteredBalanceDecimal(0);
    let totalBackfillRepaid = new RegisteredBalanceDecimal(0);
    let totalBilateralOffset = new RegisteredBalanceDecimal(0);
    let totalBackfillAllocated = new RegisteredBalanceDecimal(0);
    let pendingBackfill = new RegisteredBalanceDecimal(0);
    let pendingBilateralOffset = new RegisteredBalanceDecimal(0);
    let totalExcessRepaid = new RegisteredBalanceDecimal(0);
    let totalNetRemaining = new RegisteredBalanceDecimal(0);
    let totalAvailableForFormalApply = new RegisteredBalanceDecimal(0);

    const items = [];
    for (const [contributorKey, ledger] of ledgersByContributorKey.entries()) {
      if (filterContributorKey && contributorKey !== filterContributorKey) continue;
      const meta = metaByContributorKey.get(contributorKey);
      const parsed = parseContributorKey(contributorKey);
      const contributorName =
        meta?.contributorName ??
        (parsed.contributorKind === "person" || parsed.contributorKind === "other"
          ? parsed.value
          : contributorKey);
      const contributorId =
        meta?.contributorId ??
        (parsed.contributorKind === "company" ||
        parsed.contributorKind === "construction_enterprise"
          ? parsed.value
          : null);

      if (filterCompanyId && contributorId !== filterCompanyId) continue;

      if (keyword) {
        const haystack = [
          contributorName,
          contributorKey,
          ...ledger.origins.map((o) => `${o.code ?? ""} ${o.projectName ?? ""} ${o.accountName ?? ""}`)
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(keyword)) continue;
      }

      const netRemainingDecimal = new RegisteredBalanceDecimal(
        ledger.summary.netRemainingPrincipalYuan
      );
      if (filters.onlyOutstanding && netRemainingDecimal.lte(0)) continue;

      const breakdown = breakdownByContributorKey.get(contributorKey) ?? {
        pureBackfillConfirmedYuan: "0.0000",
        pureBackfillConfirmedCount: 0,
        pureBilateralConfirmedYuan: "0.0000",
        pureBilateralConfirmedCount: 0,
        pendingBilateralOffsetYuan: "0.0000",
        pendingBilateralOffsetCount: 0
      };

      totalPrincipal = totalPrincipal.plus(ledger.summary.totalPrincipalYuan);
      totalFormalPaid = totalFormalPaid.plus(ledger.summary.totalFormalPaidYuan);
      totalFormalReserved = totalFormalReserved.plus(ledger.summary.totalFormalReservedYuan);
      totalFormalOccupied = totalFormalOccupied.plus(ledger.summary.totalFormalOccupiedYuan);
      totalBackfillRepaid = totalBackfillRepaid.plus(breakdown.pureBackfillConfirmedYuan);
      totalBilateralOffset = totalBilateralOffset.plus(breakdown.pureBilateralConfirmedYuan);
      totalBackfillAllocated = totalBackfillAllocated.plus(
        ledger.summary.totalBackfillAllocatedYuan
      );
      pendingBackfill = pendingBackfill.plus(ledger.summary.pendingBackfillYuan);
      pendingBilateralOffset = pendingBilateralOffset.plus(
        breakdown.pendingBilateralOffsetYuan
      );
      totalExcessRepaid = totalExcessRepaid.plus(ledger.summary.excessRepaidYuan);
      totalNetRemaining = totalNetRemaining.plus(ledger.summary.netRemainingPrincipalYuan);
      totalAvailableForFormalApply = totalAvailableForFormalApply.plus(
        ledger.summary.totalAvailableForFormalApplyYuan
      );

      items.push({
        contributorKey,
        contributorKind: meta?.contributorKind ?? parsed.contributorKind,
        contributorName,
        contributorId,
        totalPrincipalYuan: ledger.summary.totalPrincipalYuan,
        totalFormalPaidYuan: ledger.summary.totalFormalPaidYuan,
        totalFormalReservedYuan: ledger.summary.totalFormalReservedYuan,
        totalFormalOccupiedYuan: ledger.summary.totalFormalOccupiedYuan,
        totalBackfillRepaidYuan: breakdown.pureBackfillConfirmedYuan,
        totalBilateralOffsetYuan: breakdown.pureBilateralConfirmedYuan,
        totalCombinedBackfillAndBilateralYuan: ledger.summary.totalBackfillRepaidYuan,
        totalBackfillAllocatedYuan: ledger.summary.totalBackfillAllocatedYuan,
        pendingBackfillYuan: ledger.summary.pendingBackfillYuan,
        pendingBilateralOffsetYuan: breakdown.pendingBilateralOffsetYuan,
        excessRepaidYuan: ledger.summary.excessRepaidYuan,
        netRemainingPrincipalYuan: ledger.summary.netRemainingPrincipalYuan,
        totalAvailableForFormalApplyYuan: ledger.summary.totalAvailableForFormalApplyYuan,
        availableForOffsetYuan: ledger.summary.totalAvailableForFormalApplyYuan,
        originCount: ledger.summary.originCount,
        confirmedBackfillCount: breakdown.pureBackfillConfirmedCount,
        confirmedBilateralOffsetCount: breakdown.pureBilateralConfirmedCount,
        pendingBackfillCount: ledger.summary.pendingBackfillCount,
        pendingBilateralOffsetCount: breakdown.pendingBilateralOffsetCount,
        detailRoute: "/资金账户",
        origins: ledger.origins.map((origin) => ({
          ...origin,
          detailRoute:
            origin.sourceKind === "advance_receipt"
              ? `/资金账户/垫资借款/${encodeURIComponent(origin.sourceId)}`
              : "/资金账户"
        }))
      });
    }

    items.sort((a, b) => {
      const remDiff = new RegisteredBalanceDecimal(b.netRemainingPrincipalYuan)
        .minus(a.netRemainingPrincipalYuan)
        .toNumber();
      if (remDiff !== 0) return remDiff;
      return a.contributorName.localeCompare(b.contributorName, "zh");
    });

    return {
      totals: {
        contributorCount: items.length,
        totalPrincipalYuan: totalPrincipal.toFixed(4),
        totalFormalPaidYuan: totalFormalPaid.toFixed(4),
        totalFormalReservedYuan: totalFormalReserved.toFixed(4),
        totalFormalOccupiedYuan: totalFormalOccupied.toFixed(4),
        totalBackfillRepaidYuan: totalBackfillRepaid.toFixed(4),
        totalBilateralOffsetYuan: totalBilateralOffset.toFixed(4),
        totalBackfillAllocatedYuan: totalBackfillAllocated.toFixed(4),
        pendingBackfillYuan: pendingBackfill.toFixed(4),
        pendingBilateralOffsetYuan: pendingBilateralOffset.toFixed(4),
        excessRepaidYuan: totalExcessRepaid.toFixed(4),
        netRemainingPrincipalYuan: totalNetRemaining.toFixed(4),
        totalAvailableForFormalApplyYuan: totalAvailableForFormalApply.toFixed(4)
      },
      items
    };
  }

  async inbound(actorId: string, query: LoanLedgerInboundQueryDto = {}) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.assertLedgerReadAccess(tx, actorId);
      const snapshot = await this.loadInboundSnapshot(tx);

      return this.projectInboundBucketItems(
        snapshot.ledgersByContributorKey,
        snapshot.metaByContributorKey,
        snapshot.breakdownByContributorKey,
        {
          keyword: query.keyword,
          contributorKey: query.contributorKey,
          onlyOutstanding: query.onlyOutstanding === "true"
        }
      );
    });
  }

  async companyTransfers(actorId: string, query: LoanLedgerCompanyTransfersQueryDto = {}) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      await this.assertLedgerReadAccess(tx, actorId);
      const [snapshot, inbound] = await Promise.all([
        this.loadCompanyTransferLoanSnapshot(tx, actorId),
        this.loadInboundSnapshot(tx)
      ]);

      const keyword = query.keyword?.trim().toLowerCase() ?? "";
      const filterCompanyId = query.companyId?.trim() || null;

      const filteredItems = snapshot.items.filter((item) => {
        if (query.kind && item.kind !== query.kind) return false;
        if (
          filterCompanyId &&
          item.sourceCompanyId !== filterCompanyId &&
          item.destinationCompanyId !== filterCompanyId &&
          item.repaymentDebtorCompanyId !== filterCompanyId
        ) {
          return false;
        }
        if (query.onlyOutstanding === "true") {
          if (item.kind !== "loan") return false;
          if (!item.remainingLoanYuan || new RegisteredBalanceDecimal(item.remainingLoanYuan).lte(0)) {
            return false;
          }
        }
        if (keyword) {
          const haystack = [
            item.code,
            item.sourceCompanyName,
            item.destinationCompanyName,
            item.repaymentDebtorCompanyName ?? "",
            item.sourceProjectName,
            item.destinationProjectName,
            item.originalTransferCode ?? "",
            item.reason
          ]
            .join(" ")
            .toLowerCase();
          if (!haystack.includes(keyword)) return false;
        }
        return true;
      });

      const filteredBalances = filterCompanyId
        ? snapshot.companyBalances.filter((b) => b.companyId === filterCompanyId)
        : snapshot.companyBalances;

      const projectedInternalAdvances = this.projectInboundBucketItems(
        inbound.internalCompanyLedgersByContributorKey,
        inbound.internalCompanyMetaByContributorKey,
        inbound.internalCompanyBreakdownByContributorKey,
        {
          keyword: query.keyword,
          companyId: filterCompanyId,
          onlyOutstanding: query.onlyOutstanding === "true"
        }
      );

      return {
        excludedFromExternalTotals: true as const,
        isolationNotice: INTERNAL_TRANSFER_ISOLATION_NOTICE,
        summary: snapshot.summary,
        companyBalances: filteredBalances,
        items: filteredItems,
        internalCompanyAdvanceSummary: inbound.internalCompanyTotals,
        internalCompanyAdvances: projectedInternalAdvances.items
      };
    });
  }

  private async loadOutboundSnapshot(tx: Tx, asOfDate: string): Promise<OutboundSnapshot> {
    const [
      disbursements,
      backfillLoans,
      repayments,
      contractOffsets,
      bilateralOffsets,
      writeOffs
    ] = await Promise.all([
      typeof tx.outboundLoanDisbursement?.findMany === "function"
        ? tx.outboundLoanDisbursement.findMany({
            where: {
              status: "confirmed",
              reversedAt: null,
              outboundLoan: { entryMode: "approval" }
            },
            include: {
              outboundLoan: {
                select: {
                  id: true,
                  code: true,
                  counterpartyKey: true,
                  borrowerKind: true,
                  borrowerNameSnapshot: true,
                  borrowerBusinessPartyId: true,
                  borrowerUserId: true,
                  projectId: true,
                  projectNameSnapshot: true,
                  expectedRepayOn: true
                }
              },
              companyEntity: { select: { id: true, name: true } }
            },
            orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.outboundLoan?.findMany === "function"
        ? tx.outboundLoan.findMany({
            where: {
              entryMode: "backfill",
              status: "confirmed",
              reversedAt: null
            },
            include: {
              companyEntity: { select: { id: true, name: true } }
            },
            orderBy: [{ disbursedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.outboundLoanRepayment?.findMany === "function"
        ? tx.outboundLoanRepayment.findMany({
            where: {
              status: { in: ["confirmed", "pending_review"] },
              reversedAt: null
            },
            orderBy: [{ receivedOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.paymentExecutionOutboundLoanOffset?.findMany === "function"
        ? tx.paymentExecutionOutboundLoanOffset.findMany({
            where: {
              status: "confirmed",
              reversedAt: null
            },
            orderBy: [{ confirmedAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.loanBilateralOffsetRecord?.findMany === "function"
        ? tx.loanBilateralOffsetRecord.findMany({
            where: {
              status: { in: ["confirmed", "pending_review"] },
              reversedAt: null
            },
            orderBy: [{ offsetOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.outboundLoanWriteOff?.findMany === "function"
        ? tx.outboundLoanWriteOff.findMany({
            where: {
              status: { in: ["approved", "approval_pending"] }
            },
            orderBy: [{ createdAt: "asc" }, { id: "asc" }]
          })
        : Promise.resolve([])
    ]);

    const rawByKey = new Map<
      string,
      {
        origins: OutboundLoanOriginInput[];
        writeOffs: OutboundLoanWriteOffInput[];
        reductions: OutboundLoanReductionInput[];
      }
    >();
    const metaByCounterpartyKey = new Map<string, OutboundBorrowerMeta>();
    const expectedRepayByLoanId = new Map<string, string | null>();

    const ensureBucket = (key: string) => {
      let bucket = rawByKey.get(key);
      if (!bucket) {
        bucket = { origins: [], writeOffs: [], reductions: [] };
        rawByKey.set(key, bucket);
      }
      return bucket;
    };

    const recordMeta = (
      key: string,
      meta: {
        borrowerKind: string;
        borrowerNameSnapshot: string;
        borrowerBusinessPartyId?: string | null;
        borrowerUserId?: string | null;
      }
    ) => {
      if (!metaByCounterpartyKey.has(key)) {
        metaByCounterpartyKey.set(key, {
          borrowerKind: meta.borrowerKind as OutboundLoanBorrowerKind,
          borrowerName: meta.borrowerNameSnapshot,
          borrowerBusinessPartyId: meta.borrowerBusinessPartyId ?? null,
          borrowerUserId: meta.borrowerUserId ?? null
        });
      }
    };

    for (const disb of disbursements) {
      const loan = disb.outboundLoan;
      const key = loan.counterpartyKey;
      recordMeta(key, loan);
      expectedRepayByLoanId.set(loan.id, loan.expectedRepayOn);
      ensureBucket(key).origins.push({
        originKind: "approved_disbursement",
        originId: disb.id,
        loanId: loan.id,
        code: disb.code,
        projectId: loan.projectId,
        projectName: loan.projectNameSnapshot,
        occurredOn: disb.paidOn,
        createdAt: disb.createdAt,
        principalYuan: disb.amountYuan.toFixed(4),
        fundingChannel: disb.fundingChannel as OutboundLoanFundingChannel,
        sourceCompanyEntityId: disb.companyEntityId,
        sourceCompanyEntityName: disb.companyEntity?.name ?? null,
        sourceAccountId: disb.accountId,
        sourceAccountName: disb.accountNameSnapshot,
        expectedRepayOn: loan.expectedRepayOn,
        borrowerName: loan.borrowerNameSnapshot
      });
    }

    for (const backfill of backfillLoans) {
      const key = backfill.counterpartyKey;
      recordMeta(key, backfill);
      expectedRepayByLoanId.set(backfill.id, backfill.expectedRepayOn);
      ensureBucket(key).origins.push({
        originKind: "backfill_loan",
        originId: backfill.id,
        loanId: backfill.id,
        code: backfill.code,
        projectId: backfill.projectId,
        projectName: backfill.projectNameSnapshot,
        occurredOn: backfill.disbursedOn ?? chinaDateOnly(backfill.createdAt),
        createdAt: backfill.createdAt,
        principalYuan: backfill.amountYuan.toFixed(4),
        fundingChannel: backfill.fundingChannel as OutboundLoanFundingChannel,
        sourceCompanyEntityId: backfill.companyEntityId,
        sourceCompanyEntityName: backfill.companyEntity?.name ?? null,
        sourceAccountId: backfill.accountId,
        sourceAccountName: backfill.accountNameSnapshot,
        expectedRepayOn: backfill.expectedRepayOn,
        borrowerName: backfill.borrowerNameSnapshot
      });
    }

    for (const rep of repayments) {
      const key = rep.counterpartyKey;
      recordMeta(key, rep);
      ensureBucket(key).reductions.push({
        kind: "repayment",
        id: rep.id,
        amountYuan: rep.amountYuan.toFixed(4),
        status: rep.status,
        reversedAt: rep.reversedAt,
        occurredOn: rep.receivedOn,
        createdAt: rep.createdAt
      });
    }

    for (const offset of contractOffsets) {
      const key = offset.counterpartyKey;
      recordMeta(key, offset);
      ensureBucket(key).reductions.push({
        kind: "contract_offset",
        id: offset.id,
        amountYuan: offset.offsetAmountYuan.toFixed(4),
        status: offset.status,
        reversedAt: offset.reversedAt,
        occurredOn: chinaDateOnly(offset.confirmedAt),
        createdAt: offset.createdAt
      });
    }

    for (const bilateral of bilateralOffsets) {
      const key = bilateral.counterpartyKey;
      recordMeta(key, {
        borrowerKind: bilateral.counterpartyKind,
        borrowerNameSnapshot: bilateral.counterpartyNameSnapshot,
        borrowerBusinessPartyId:
          bilateral.counterpartyKind === "construction_enterprise"
            ? bilateral.counterpartyId
            : null,
        borrowerUserId: null
      });
      ensureBucket(key).reductions.push({
        kind: "bilateral_offset",
        id: bilateral.id,
        amountYuan: bilateral.amountYuan.toFixed(4),
        status: bilateral.status,
        reversedAt: bilateral.reversedAt,
        occurredOn: bilateral.offsetOn,
        createdAt: bilateral.createdAt
      });
    }

    for (const writeOff of writeOffs) {
      const key = writeOff.counterpartyKey;
      const originKind = writeOff.originKind as OutboundLoanOriginKind;
      const originId =
        originKind === "approved_disbursement"
          ? writeOff.outboundLoanDisbursementId
          : writeOff.outboundLoanId;
      if (!originId) continue;
      recordMeta(key, {
        borrowerKind: writeOff.borrowerKind,
        borrowerNameSnapshot: writeOff.borrowerNameSnapshot
      });
      ensureBucket(key).writeOffs.push({
        id: writeOff.id,
        originKind,
        originId,
        amountYuan: writeOff.amountYuan.toFixed(4),
        status: writeOff.status,
        reversedAt: null
      });
    }

    const ledgersByCounterpartyKey = new Map<string, OutboundLoanRollingLedger>();
    const originsByLoanId = new Map<string, OutboundLoanOriginAllocation[]>();

    let outstandingBorrowerCount = 0;
    let totalPrincipal = new RegisteredBalanceDecimal(0);
    let totalConfirmedWriteOff = new RegisteredBalanceDecimal(0);
    let totalPendingWriteOff = new RegisteredBalanceDecimal(0);
    let totalCollectiblePrincipal = new RegisteredBalanceDecimal(0);
    let totalConfirmedRepayment = new RegisteredBalanceDecimal(0);
    let totalConfirmedContractOffset = new RegisteredBalanceDecimal(0);
    let totalConfirmedBilateralOffset = new RegisteredBalanceDecimal(0);
    let totalAllocatedReduction = new RegisteredBalanceDecimal(0);
    let netRemainingPrincipal = new RegisteredBalanceDecimal(0);
    let excessReceived = new RegisteredBalanceDecimal(0);
    let overdueOriginCount = 0;

    for (const [key, bucket] of rawByKey.entries()) {
      const ledger = projectOutboundLoanRollingLedger({
        counterpartyKey: key,
        origins: bucket.origins,
        writeOffs: bucket.writeOffs,
        reductions: bucket.reductions
      });
      ledgersByCounterpartyKey.set(key, ledger);

      totalPrincipal = totalPrincipal.plus(ledger.summary.totalPrincipalYuan);
      totalConfirmedWriteOff = totalConfirmedWriteOff.plus(
        ledger.summary.totalConfirmedWriteOffYuan
      );
      totalPendingWriteOff = totalPendingWriteOff.plus(ledger.summary.totalPendingWriteOffYuan);
      totalCollectiblePrincipal = totalCollectiblePrincipal.plus(
        ledger.summary.totalCollectiblePrincipalYuan
      );
      totalConfirmedRepayment = totalConfirmedRepayment.plus(
        ledger.summary.totalConfirmedRepaymentYuan
      );
      totalConfirmedContractOffset = totalConfirmedContractOffset.plus(
        ledger.summary.totalConfirmedContractOffsetYuan
      );
      totalConfirmedBilateralOffset = totalConfirmedBilateralOffset.plus(
        ledger.summary.totalConfirmedBilateralOffsetYuan
      );
      totalAllocatedReduction = totalAllocatedReduction.plus(
        ledger.summary.totalAllocatedReductionYuan
      );
      netRemainingPrincipal = netRemainingPrincipal.plus(ledger.summary.netRemainingPrincipalYuan);
      excessReceived = excessReceived.plus(ledger.summary.excessReceivedYuan);
      if (new RegisteredBalanceDecimal(ledger.summary.netRemainingPrincipalYuan).gt(0)) {
        outstandingBorrowerCount += 1;
      }

      for (const origin of ledger.origins) {
        if (origin.loanId) {
          const list = originsByLoanId.get(origin.loanId);
          if (list) list.push(origin);
          else originsByLoanId.set(origin.loanId, [origin]);
        }
        const originOverdue = evaluateOutboundLoanOverdue({
          expectedRepayOn: origin.expectedRepayOn,
          remainingPrincipalYuan: origin.remainingPrincipalYuan,
          asOf: asOfDate
        });
        if (originOverdue.isOverdue) {
          overdueOriginCount += 1;
        }
      }
    }

    const overdueByLoanId = new Map<
      string,
      OutboundLoanOverdueStatus & { remainingPrincipalYuan: string }
    >();
    let overdueCount = 0;
    let overdueAmount = new RegisteredBalanceDecimal(0);

    for (const [loanId, origins] of originsByLoanId.entries()) {
      const expectedRepayOn =
        expectedRepayByLoanId.get(loanId) ?? origins[0]?.expectedRepayOn ?? null;
      const status = evaluateOutboundLoanOverdueFromOrigins({
        expectedRepayOn,
        origins,
        asOf: asOfDate
      });
      overdueByLoanId.set(loanId, status);
      if (status.isOverdue) {
        overdueCount += 1;
        overdueAmount = overdueAmount.plus(status.remainingPrincipalYuan);
      }
    }

    return {
      asOfDate,
      ledgersByCounterpartyKey,
      metaByCounterpartyKey,
      originsByLoanId,
      overdueByLoanId,
      totals: {
        borrowerCount: ledgersByCounterpartyKey.size,
        outstandingBorrowerCount,
        totalPrincipalYuan: totalPrincipal.toFixed(4),
        totalConfirmedWriteOffYuan: totalConfirmedWriteOff.toFixed(4),
        totalPendingWriteOffYuan: totalPendingWriteOff.toFixed(4),
        totalCollectiblePrincipalYuan: totalCollectiblePrincipal.toFixed(4),
        totalConfirmedRepaymentYuan: totalConfirmedRepayment.toFixed(4),
        totalConfirmedContractOffsetYuan: totalConfirmedContractOffset.toFixed(4),
        totalConfirmedBilateralOffsetYuan: totalConfirmedBilateralOffset.toFixed(4),
        totalAllocatedReductionYuan: totalAllocatedReduction.toFixed(4),
        netRemainingPrincipalYuan: netRemainingPrincipal.toFixed(4),
        excessReceivedYuan: excessReceived.toFixed(4),
        overdueCount,
        overdueOriginCount,
        overdueAmountYuan: overdueAmount.toFixed(4)
      }
    };
  }

  private async loadInboundSnapshot(tx: Tx): Promise<InboundSnapshot> {
    const backfillClient = tx as unknown as {
      principalRepaymentBackfillRecord?: Prisma.TransactionClient["principalRepaymentBackfillRecord"];
    };

    const [rawAdvances, rawPaymentAdvances, rawPaymentAdvanceAdjustments, rawBackfills, rawBilateralOffsets, rawActiveCompanies] =
      await Promise.all([
      typeof tx.registeredFundAdvanceReceipt?.findMany === "function"
        ? tx.registeredFundAdvanceReceipt.findMany({
            where: {
              status: "confirmed",
              reversedAt: null,
              historicalRepaymentStatus: { not: "full" },
              companyOwned: null,
              contributorKind: { not: "unknown" },
              contributorNameSnapshot: { not: null }
            },
            include: {
              project: { select: { id: true, name: true } },
              account: {
                select: {
                  kind: true,
                  scopeKey: true,
                  company: { select: { name: true } }
                }
              }
            }
          })
        : Promise.resolve([]),
      typeof tx.registeredPaymentProjectAdvance?.findMany === "function"
        ? tx.registeredPaymentProjectAdvance.findMany({
            include: {
              project: { select: { id: true, name: true } },
              account: {
                select: {
                  kind: true,
                  scopeKey: true,
                  company: { select: { name: true } }
                }
              },
              creditorCompany: { select: { id: true, name: true } },
              execution: {
                select: {
                  paidAt: true,
                  registeredFunding: { select: { actualPayerSnapshot: true } }
                }
              }
            }
          })
        : Promise.resolve([]),
      typeof (tx as unknown as {
        registeredPaymentProjectAdvanceAdjustment?: {
          findMany?: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
        };
      }).registeredPaymentProjectAdvanceAdjustment?.findMany === "function"
        ? (tx as unknown as {
            registeredPaymentProjectAdvanceAdjustment: {
              findMany: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
            };
          }).registeredPaymentProjectAdvanceAdjustment.findMany({
            select: { executionId: true, amountCents: true }
          })
        : Promise.resolve([]),
      typeof backfillClient.principalRepaymentBackfillRecord?.findMany === "function"
        ? backfillClient.principalRepaymentBackfillRecord.findMany({
            where: {
              status: { in: ["confirmed", "pending_review", "returned"] },
              reversedAt: null
            },
            orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.loanBilateralOffsetRecord?.findMany === "function"
        ? tx.loanBilateralOffsetRecord.findMany({
            where: {
              status: { in: ["confirmed", "pending_review"] },
              reversedAt: null
            },
            orderBy: [{ offsetOn: "asc" }, { createdAt: "asc" }]
          })
        : Promise.resolve([]),
      typeof tx.companyEntity?.findMany === "function"
        ? tx.companyEntity.findMany({
            select: { id: true, isActive: true }
          })
        : Promise.resolve([])
    ]);

    // 停用我方公司（isActive=false）的历史内部垫资仍属我方内部往来，必须留在内部隔离桶，严禁跌入对外应付借款
    const ownCompanyIdSet = new Set(rawActiveCompanies.map((company) => company.id));

    const originsByKey = new Map<string, RollingPrincipalOriginInput[]>();
    const metaByKey = new Map<string, InboundContributorMeta>();
    const originSourceIds: string[] = [];

    for (const row of rawAdvances) {
      const key =
        row.contributorKey ??
        tryBuildContributorKey({
          contributorKind: row.contributorKind as PrincipalContributorKind,
          contributorId: row.contributorId,
          contributorName: row.contributorNameSnapshot
        });
      if (!key) continue;

      const effectivePrincipal = new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)).minus(
        row.historicalRepaidYuan.toFixed(4)
      );
      if (effectivePrincipal.lte(0)) continue;

      originSourceIds.push(row.id);
      const parsedKey = parseContributorKey(key);
      const contributorName =
        row.contributorNameSnapshot ??
        (parsedKey.contributorKind === "person" || parsedKey.contributorKind === "other"
          ? parsedKey.value
          : key);
      if (!metaByKey.has(key)) {
        metaByKey.set(key, {
          contributorKind: row.contributorKind as PrincipalContributorKind,
          contributorName,
          contributorId:
            row.contributorKind === "company" || row.contributorKind === "construction_enterprise"
              ? row.contributorId
              : null
        });
      }

      const list = originsByKey.get(key) ?? [];
      list.push({
        sourceKind: "advance_receipt",
        sourceId: row.id,
        code: row.code,
        projectId: row.projectId,
        projectName: row.project?.name ?? null,
        occurredOn: row.receivedOn,
        createdAt: row.createdAt ?? row.receivedOn,
        effectivePrincipalYuan: effectivePrincipal.toFixed(4),
        originalAmountYuan: row.amountYuan.toFixed(4),
        historicalRepaidYuan: row.historicalRepaidYuan.toFixed(4),
        openingTreatment: row.openingTreatment,
        scopeKey: row.account?.scopeKey ?? null,
        accountName: formatAccountDisplayName(row.account),
        contributorName
      });
      originsByKey.set(key, list);
    }

    const paymentAdvanceAdjustmentCentsByExecutionId = new Map<string, bigint>();
    for (const adj of rawPaymentAdvanceAdjustments) {
      paymentAdvanceAdjustmentCentsByExecutionId.set(
        adj.executionId,
        (paymentAdvanceAdjustmentCentsByExecutionId.get(adj.executionId) ?? 0n) + adj.amountCents
      );
    }

    for (const row of rawPaymentAdvances) {
      const adjustedCents = paymentAdvanceAdjustmentCentsByExecutionId.get(row.executionId) ?? 0n;
      const netAmountCents = row.amountCents > adjustedCents ? row.amountCents - adjustedCents : 0n;
      if (netAmountCents <= 0n) continue;
      const key = buildPaymentAdvanceContributorKey(row.creditorCompanyId);
      const contributorName =
        row.creditorCompany?.name ??
        readSnapshotName(row.execution?.registeredFunding?.actualPayerSnapshot) ??
        "垫付款公司";
      const principalYuan = paymentAdvanceCentsToYuan(netAmountCents);
      originSourceIds.push(row.executionId);
      if (!metaByKey.has(key)) {
        metaByKey.set(key, {
          contributorKind: "company",
          contributorName,
          contributorId: row.creditorCompanyId
        });
      }

      const list = originsByKey.get(key) ?? [];
      list.push({
        sourceKind: "payment_advance",
        sourceId: row.executionId,
        code: null,
        projectId: row.projectId,
        projectName: row.project?.name ?? null,
        occurredOn: chinaDateOnly(row.execution?.paidAt ?? row.createdAt ?? new Date()),
        createdAt: row.createdAt ?? row.execution?.paidAt ?? new Date(),
        effectivePrincipalYuan: principalYuan,
        originalAmountYuan: principalYuan,
        historicalRepaidYuan: "0.0000",
        openingTreatment: null,
        scopeKey: row.account?.scopeKey ?? null,
        accountName: formatAccountDisplayName(row.account),
        contributorName
      });
      originsByKey.set(key, list);
    }

    const rawApplications =
      originSourceIds.length && typeof tx.registeredPrincipalReturnApplication?.findMany === "function"
        ? await tx.registeredPrincipalReturnApplication.findMany({
            where: {
              sourceKind: { in: ["advance_receipt", "payment_advance"] },
              sourceId: { in: originSourceIds }
            },
            select: {
              id: true,
              sourceKind: true,
              sourceId: true,
              status: true,
              requestedYuan: true,
              approvedYuan: true,
              paidYuan: true
            }
          })
        : [];

    const appsByOrigin = new Map<string, RollingPrincipalFormalApplicationInput[]>();
    for (const app of rawApplications) {
      if (app.sourceKind !== "advance_receipt" && app.sourceKind !== "payment_advance") continue;
      const originKey = `${app.sourceKind}\u0000${app.sourceId}`;
      const list = appsByOrigin.get(originKey) ?? [];
      list.push({
        id: app.id,
        sourceKind: app.sourceKind,
        sourceId: app.sourceId,
        status: app.status,
        requestedYuan: app.requestedYuan.toFixed(4),
        approvedYuan: app.approvedYuan ? app.approvedYuan.toFixed(4) : null,
        paidYuan: app.paidYuan.toFixed(4)
      });
      appsByOrigin.set(originKey, list);
    }

    const backfillsByKey = new Map<string, RollingPrincipalBackfillInput[]>();
    const breakdownMutByKey = new Map<
      string,
      {
        pureBackfillConfirmed: InstanceType<typeof RegisteredBalanceDecimal>;
        pureBackfillConfirmedCount: number;
        pureBilateralConfirmed: InstanceType<typeof RegisteredBalanceDecimal>;
        pureBilateralConfirmedCount: number;
        pendingBilateralOffset: InstanceType<typeof RegisteredBalanceDecimal>;
        pendingBilateralOffsetCount: number;
      }
    >();

    const ensureBreakdown = (key: string) => {
      let current = breakdownMutByKey.get(key);
      if (!current) {
        current = {
          pureBackfillConfirmed: new RegisteredBalanceDecimal(0),
          pureBackfillConfirmedCount: 0,
          pureBilateralConfirmed: new RegisteredBalanceDecimal(0),
          pureBilateralConfirmedCount: 0,
          pendingBilateralOffset: new RegisteredBalanceDecimal(0),
          pendingBilateralOffsetCount: 0
        };
        breakdownMutByKey.set(key, current);
      }
      return current;
    };

    for (const row of rawBackfills) {
      if (!metaByKey.has(row.contributorKey)) {
        metaByKey.set(row.contributorKey, {
          contributorKind: row.contributorKind as PrincipalContributorKind,
          contributorName: row.contributorNameSnapshot,
          contributorId: row.contributorId
        });
      }
      const list = backfillsByKey.get(row.contributorKey) ?? [];
      list.push({
        id: `backfill:${row.id}`,
        amountYuan: row.amountYuan.toFixed(4),
        status: row.status,
        reversedAt: row.reversedAt,
        paidOn: row.paidOn
      });
      backfillsByKey.set(row.contributorKey, list);

      if (row.status === "confirmed" && !row.reversedAt) {
        const b = ensureBreakdown(row.contributorKey);
        b.pureBackfillConfirmed = b.pureBackfillConfirmed.plus(row.amountYuan.toFixed(4));
        b.pureBackfillConfirmedCount += 1;
      }
    }

    for (const row of rawBilateralOffsets) {
      if (!metaByKey.has(row.counterpartyKey)) {
        metaByKey.set(row.counterpartyKey, {
          contributorKind: row.counterpartyKind as PrincipalContributorKind,
          contributorName: row.counterpartyNameSnapshot,
          contributorId: row.counterpartyId
        });
      }
      const b = ensureBreakdown(row.counterpartyKey);
      if (row.status === "confirmed" && !row.reversedAt) {
        // Mirrors #400 jg_registered_principal_return_application_check() & jg_loan_bilateral_offset_cap_check():
        // confirmed LoanBilateralOffsetRecord enters the inbound rolling reduction pool alongside confirmed backfills.
        const list = backfillsByKey.get(row.counterpartyKey) ?? [];
        list.push({
          id: `bilateral_offset:${row.id}`,
          amountYuan: row.amountYuan.toFixed(4),
          status: "confirmed",
          reversedAt: null,
          paidOn: row.offsetOn
        });
        backfillsByKey.set(row.counterpartyKey, list);

        b.pureBilateralConfirmed = b.pureBilateralConfirmed.plus(row.amountYuan.toFixed(4));
        b.pureBilateralConfirmedCount += 1;
      } else if (row.status === "pending_review" && !row.reversedAt) {
        b.pendingBilateralOffset = b.pendingBilateralOffset.plus(row.amountYuan.toFixed(4));
        b.pendingBilateralOffsetCount += 1;
      }
    }

    const allKeys = new Set<string>([
      ...originsByKey.keys(),
      ...backfillsByKey.keys(),
      ...breakdownMutByKey.keys()
    ]);

    const createAccumulator = () => ({
      ledgersByContributorKey: new Map<string, ContributorRollingPrincipalLedger>(),
      metaByContributorKey: new Map<string, InboundContributorMeta>(),
      breakdownByContributorKey: new Map<string, InboundContributorBreakdown>(),
      outstandingContributorCount: 0,
      totalPrincipal: new RegisteredBalanceDecimal(0),
      totalFormalPaid: new RegisteredBalanceDecimal(0),
      totalFormalReserved: new RegisteredBalanceDecimal(0),
      totalFormalOccupied: new RegisteredBalanceDecimal(0),
      totalBackfillRepaid: new RegisteredBalanceDecimal(0),
      totalBilateralOffset: new RegisteredBalanceDecimal(0),
      totalBackfillAllocated: new RegisteredBalanceDecimal(0),
      pendingBackfill: new RegisteredBalanceDecimal(0),
      pendingBilateralOffset: new RegisteredBalanceDecimal(0),
      excessRepaid: new RegisteredBalanceDecimal(0),
      netRemainingPrincipal: new RegisteredBalanceDecimal(0),
      totalAvailableForFormalApply: new RegisteredBalanceDecimal(0)
    });

    const externalAcc = createAccumulator();
    const internalAcc = createAccumulator();

    for (const key of allKeys) {
      const origins = originsByKey.get(key) ?? [];
      const backfills = backfillsByKey.get(key) ?? [];
      const applications: RollingPrincipalFormalApplicationInput[] = [];
      for (const origin of origins) {
        const originApps = appsByOrigin.get(`${origin.sourceKind}\u0000${origin.sourceId}`);
        if (originApps) applications.push(...originApps);
      }

      const ledger = projectContributorRollingPrincipal({
        contributorKey: key,
        origins,
        applications,
        backfills
      });

      const mut = breakdownMutByKey.get(key);
      const breakdown: InboundContributorBreakdown = {
        pureBackfillConfirmedYuan: mut ? mut.pureBackfillConfirmed.toFixed(4) : "0.0000",
        pureBackfillConfirmedCount: mut?.pureBackfillConfirmedCount ?? 0,
        pureBilateralConfirmedYuan: mut ? mut.pureBilateralConfirmed.toFixed(4) : "0.0000",
        pureBilateralConfirmedCount: mut?.pureBilateralConfirmedCount ?? 0,
        pendingBilateralOffsetYuan: mut ? mut.pendingBilateralOffset.toFixed(4) : "0.0000",
        pendingBilateralOffsetCount: mut?.pendingBilateralOffsetCount ?? 0
      };

      const meta = metaByKey.get(key);
      const parsedKey = parseContributorKey(key);
      const contributorKind = meta?.contributorKind ?? parsedKey.contributorKind;
      const contributorId =
        meta?.contributorId ??
        (parsedKey.contributorKind === "company" ||
        parsedKey.contributorKind === "construction_enterprise"
          ? parsedKey.value
          : null);
      const isInternalCompanyAdvance =
        origins.some((o) => o.sourceKind === "payment_advance") ||
        contributorKind === "company" ||
        (contributorId !== null && ownCompanyIdSet.has(contributorId));

      const target = isInternalCompanyAdvance ? internalAcc : externalAcc;
      target.ledgersByContributorKey.set(key, ledger);
      if (meta) target.metaByContributorKey.set(key, meta);
      target.breakdownByContributorKey.set(key, breakdown);

      target.totalPrincipal = target.totalPrincipal.plus(ledger.summary.totalPrincipalYuan);
      target.totalFormalPaid = target.totalFormalPaid.plus(ledger.summary.totalFormalPaidYuan);
      target.totalFormalReserved = target.totalFormalReserved.plus(
        ledger.summary.totalFormalReservedYuan
      );
      target.totalFormalOccupied = target.totalFormalOccupied.plus(
        ledger.summary.totalFormalOccupiedYuan
      );
      target.totalBackfillRepaid = target.totalBackfillRepaid.plus(
        breakdown.pureBackfillConfirmedYuan
      );
      target.totalBilateralOffset = target.totalBilateralOffset.plus(
        breakdown.pureBilateralConfirmedYuan
      );
      target.totalBackfillAllocated = target.totalBackfillAllocated.plus(
        ledger.summary.totalBackfillAllocatedYuan
      );
      target.pendingBackfill = target.pendingBackfill.plus(ledger.summary.pendingBackfillYuan);
      target.pendingBilateralOffset = target.pendingBilateralOffset.plus(
        breakdown.pendingBilateralOffsetYuan
      );
      target.excessRepaid = target.excessRepaid.plus(ledger.summary.excessRepaidYuan);
      target.netRemainingPrincipal = target.netRemainingPrincipal.plus(
        ledger.summary.netRemainingPrincipalYuan
      );
      target.totalAvailableForFormalApply = target.totalAvailableForFormalApply.plus(
        ledger.summary.totalAvailableForFormalApplyYuan
      );
      if (new RegisteredBalanceDecimal(ledger.summary.netRemainingPrincipalYuan).gt(0)) {
        target.outstandingContributorCount += 1;
      }
    }

    const toTotals = (acc: ReturnType<typeof createAccumulator>): InboundTotalsSummary => ({
      contributorCount: acc.ledgersByContributorKey.size,
      outstandingContributorCount: acc.outstandingContributorCount,
      totalPrincipalYuan: acc.totalPrincipal.toFixed(4),
      totalFormalPaidYuan: acc.totalFormalPaid.toFixed(4),
      totalFormalReservedYuan: acc.totalFormalReserved.toFixed(4),
      totalFormalOccupiedYuan: acc.totalFormalOccupied.toFixed(4),
      totalBackfillRepaidYuan: acc.totalBackfillRepaid.toFixed(4),
      totalBilateralOffsetYuan: acc.totalBilateralOffset.toFixed(4),
      totalBackfillAllocatedYuan: acc.totalBackfillAllocated.toFixed(4),
      pendingBackfillYuan: acc.pendingBackfill.toFixed(4),
      pendingBilateralOffsetYuan: acc.pendingBilateralOffset.toFixed(4),
      excessRepaidYuan: acc.excessRepaid.toFixed(4),
      netRemainingPrincipalYuan: acc.netRemainingPrincipal.toFixed(4),
      totalAvailableForFormalApplyYuan: acc.totalAvailableForFormalApply.toFixed(4)
    });

    return {
      ledgersByContributorKey: externalAcc.ledgersByContributorKey,
      metaByContributorKey: externalAcc.metaByContributorKey,
      breakdownByContributorKey: externalAcc.breakdownByContributorKey,
      totals: toTotals(externalAcc),
      internalCompanyLedgersByContributorKey: internalAcc.ledgersByContributorKey,
      internalCompanyMetaByContributorKey: internalAcc.metaByContributorKey,
      internalCompanyBreakdownByContributorKey: internalAcc.breakdownByContributorKey,
      internalCompanyTotals: {
        excludedFromExternalTotals: true as const,
        ...toTotals(internalAcc)
      }
    };
  }

  private async loadEmployeeLoanSnapshot(tx: Tx, asOfDate: string): Promise<EmployeeLoanSnapshot> {
    const [accounts, loanClaims] = await Promise.all([
      typeof tx.employeeProjectLoanAccount?.findMany === "function"
        ? tx.employeeProjectLoanAccount.findMany({
            orderBy: [{ updatedAt: "desc" }]
          })
        : Promise.resolve([]),
      typeof tx.expenseClaim?.findMany === "function"
        ? tx.expenseClaim.findMany({
            where: {
              claimType: "loan",
              voidedAt: null,
              status: { notIn: ["draft", "rejected", "withdrawn", "voided", "abandoned"] }
            },
            select: {
              id: true,
              code: true,
              status: true,
              projectId: true,
              companyEntityId: true,
              applicantUserId: true,
              applicantNameSnapshot: true,
              applicantPhoneSnapshot: true,
              reason: true,
              requestedAmountCents: true,
              fundedAmountCents: true,
              loanExpectedClearanceAt: true,
              createdAt: true,
              updatedAt: true
            },
            orderBy: [{ updatedAt: "desc" }]
          })
        : Promise.resolve([])
    ]);

    const userIds = [
      ...new Set(
        [
          ...accounts.flatMap((a) => (a.userId ? [a.userId] : [])),
          ...loanClaims.flatMap((c) => (c.applicantUserId ? [c.applicantUserId] : []))
        ].filter(Boolean)
      )
    ];
    const projectIds = [
      ...new Set(
        [
          ...accounts.flatMap((a) => (a.projectId ? [a.projectId] : [])),
          ...loanClaims.flatMap((c) => (c.projectId ? [c.projectId] : []))
        ].filter(Boolean)
      )
    ];
    const companyIds = [
      ...new Set(
        [
          ...accounts.flatMap((a) => (a.companyEntityId ? [a.companyEntityId] : [])),
          ...loanClaims.flatMap((c) => (c.companyEntityId ? [c.companyEntityId] : []))
        ].filter(Boolean)
      )
    ];

    const [users, projects, companies] = await Promise.all([
      userIds.length && typeof tx.user?.findMany === "function"
        ? tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
      projectIds.length && typeof tx.project?.findMany === "function"
        ? tx.project.findMany({
            where: { id: { in: projectIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([]),
      companyIds.length && typeof tx.companyEntity?.findMany === "function"
        ? tx.companyEntity.findMany({
            where: { id: { in: companyIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const userNameById = new Map(users.map((u) => [u.id, u.name]));
    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const companyNameById = new Map(companies.map((c) => [c.id, c.name]));

    const resolveAccountBorrower = (account: (typeof accounts)[number]) => {
      const derived = tryBuildEmployeeLoanBorrowerKey({
        userId: account.userId,
        externalName: account.borrowerNameSnapshot
      });
      const borrowerKind: EmployeeLoanBorrowerKind =
        account.borrowerKind === "external_person" || account.borrowerKind === "system_user"
          ? account.borrowerKind
          : derived?.borrowerKind ?? (account.userId ? "system_user" : "external_person");
      const borrowerKey =
        account.borrowerKey?.trim() ||
        derived?.borrowerKey ||
        (account.userId ? `user:${account.userId}` : `external:${account.id}`);
      return { borrowerKind, borrowerKey };
    };

    // Map each account by (borrowerKey, scopeKey) so system and external petty-cash claims link identically to ExpenseClaimService.detail()
    const accountKeySet = new Set(
      accounts.map((a) => `${resolveAccountBorrower(a).borrowerKey}\u0000${a.scopeKey}`)
    );
    const claimsByAccountKey = new Map<string, typeof loanClaims>();

    const excludedLoanClaimStatuses = new Set(["draft", "rejected", "withdrawn", "voided", "abandoned"]);
    for (const claim of loanClaims) {
      if (excludedLoanClaimStatuses.has(claim.status)) continue;
      const claimBorrower = tryBuildEmployeeLoanBorrowerKey({
        userId: claim.applicantUserId,
        externalName: claim.applicantUserId ? null : claim.applicantNameSnapshot
      });
      if (!claimBorrower) continue;
      const primaryScopeKey = claim.projectId ? `project:${claim.projectId}` : "general";
      let matchedKey = `${claimBorrower.borrowerKey}\u0000${primaryScopeKey}`;
      if (!accountKeySet.has(matchedKey) && !claim.projectId && claim.companyEntityId) {
        const fallbackKey = `${claimBorrower.borrowerKey}\u0000company:${claim.companyEntityId}`;
        if (accountKeySet.has(fallbackKey)) {
          matchedKey = fallbackKey;
        }
      }
      if (!accountKeySet.has(matchedKey)) continue;
      const list = claimsByAccountKey.get(matchedKey) ?? [];
      list.push(claim);
      claimsByAccountKey.set(matchedKey, list);
    }

    let totalFunded = new RegisteredBalanceDecimal(0);
    let totalOffset = new RegisteredBalanceDecimal(0);
    let totalRepaid = new RegisteredBalanceDecimal(0);
    let totalReservedOffset = new RegisteredBalanceDecimal(0);
    let totalBalance = new RegisteredBalanceDecimal(0);
    let outstandingCount = 0;

    const items: EmployeeLoanItem[] = [];

    for (const account of accounts) {
      const { borrowerKind, borrowerKey } = resolveAccountBorrower(account);
      const accountKey = `${borrowerKey}\u0000${account.scopeKey}`;
      const linkedClaims = claimsByAccountKey.get(accountKey) ?? [];
      const latestClaim = linkedClaims[0] ?? null;

      const fundedCents = account.fundedAmountCents > 0n ? account.fundedAmountCents : 0n;
      const offsetCents = account.offsetAmountCents > 0n ? account.offsetAmountCents : 0n;
      const repaidCents = account.repaidAmountCents > 0n ? account.repaidAmountCents : 0n;
      const reservedOffsetCents =
        account.reservedOffsetAmountCents > 0n ? account.reservedOffsetAmountCents : 0n;
      const balanceCents = account.balanceAmountCents > 0n ? account.balanceAmountCents : 0n;

      const fundedAmountYuan = centsToYuan(fundedCents);
      const offsetAmountYuan = centsToYuan(offsetCents);
      const repaidAmountYuan = centsToYuan(repaidCents);
      const reservedOffsetAmountYuan = centsToYuan(reservedOffsetCents);
      const balanceAmountYuan = centsToYuan(balanceCents);

      totalFunded = totalFunded.plus(fundedAmountYuan);
      totalOffset = totalOffset.plus(offsetAmountYuan);
      totalRepaid = totalRepaid.plus(repaidAmountYuan);
      totalReservedOffset = totalReservedOffset.plus(reservedOffsetAmountYuan);
      totalBalance = totalBalance.plus(balanceAmountYuan);
      if (balanceCents > 0n) {
        outstandingCount += 1;
      }

      // Expected clearance date: FIFO-clear oldest disbursed claims by offset + repaid so
      // historically cleared, abandoned, or undisbursed claims never trigger false overdue alerts.
      let expectedClearanceOn: string | null = null;
      if (balanceCents > 0n) {
        const disbursedClaimsAsc = linkedClaims
          .filter((c) => c.fundedAmountCents > 0n)
          .slice()
          .sort((a, b) => {
            const aTime = (a.createdAt ?? a.updatedAt).getTime();
            const bTime = (b.createdAt ?? b.updatedAt).getTime();
            if (aTime !== bTime) return aTime - bTime;
            const aDue = a.loanExpectedClearanceAt?.getTime() ?? Number.POSITIVE_INFINITY;
            const bDue = b.loanExpectedClearanceAt?.getTime() ?? Number.POSITIVE_INFINITY;
            if (aDue !== bDue) return aDue - bDue;
            return a.id.localeCompare(b.id);
          });
        let remainingCleared = offsetCents + repaidCents;
        const openClearanceDates: string[] = [];
        for (const claim of disbursedClaimsAsc) {
          if (claim.fundedAmountCents <= remainingCleared) {
            remainingCleared -= claim.fundedAmountCents;
            continue;
          }
          remainingCleared = 0n;
          if (claim.loanExpectedClearanceAt) {
            openClearanceDates.push(chinaDateOnly(claim.loanExpectedClearanceAt));
          }
        }
        openClearanceDates.sort();
        expectedClearanceOn = openClearanceDates[0] ?? null;
      }
      const overdue = evaluateOutboundLoanOverdue({
        expectedRepayOn: expectedClearanceOn,
        remainingPrincipalYuan: balanceAmountYuan,
        asOf: asOfDate
      });

      const employeeName = account.userId
        ? userNameById.get(account.userId) ??
          account.borrowerNameSnapshot?.trim() ??
          latestClaim?.applicantNameSnapshot ??
          account.userId
        : account.borrowerNameSnapshot?.trim() ||
          latestClaim?.applicantNameSnapshot?.trim() ||
          "非系统内人员";
      const borrowerPhone =
        account.borrowerPhoneSnapshot?.trim() ||
        latestClaim?.applicantPhoneSnapshot?.trim() ||
        null;
      const projectName = account.projectId
        ? projectNameById.get(account.projectId) ?? "关联项目"
        : "公司日常";
      const companyEntityName = account.companyEntityId
        ? companyNameById.get(account.companyEntityId) ?? null
        : null;

      const claimsBrief: EmployeeLoanClaimBrief[] = linkedClaims.map((claim) => ({
        id: claim.id,
        code: claim.code,
        status: claim.status,
        requestedAmountYuan: centsToYuan(claim.requestedAmountCents),
        fundedAmountYuan: centsToYuan(claim.fundedAmountCents),
        expectedClearanceOn: claim.loanExpectedClearanceAt
          ? chinaDateOnly(claim.loanExpectedClearanceAt)
          : null,
        reason: claim.reason,
        detailRoute: `/费用与报销/${encodeURIComponent(claim.id)}`
      }));

      items.push({
        loanAccountId: account.id,
        userId: account.userId ?? null,
        borrowerKind,
        borrowerKey,
        borrowerPhone,
        employeeName,
        scopeKey: account.scopeKey,
        scopeType: account.projectId ? "project" : "company_general",
        projectId: account.projectId,
        projectName,
        companyEntityId: account.companyEntityId,
        companyEntityName,
        fundedAmountYuan,
        offsetAmountYuan,
        repaidAmountYuan,
        reservedOffsetAmountYuan,
        balanceAmountYuan,
        expectedClearanceOn,
        isOverdue: overdue.isOverdue,
        overdueDays: overdue.overdueDays,
        claimCount: claimsBrief.length,
        latestClaimId: latestClaim?.id ?? null,
        latestClaimCode: latestClaim?.code ?? null,
        latestClaimStatus: latestClaim?.status ?? null,
        detailRoute: latestClaim
          ? `/费用与报销/${encodeURIComponent(latestClaim.id)}`
          : "/费用与报销工作台",
        claims: claimsBrief,
        updatedAt: account.updatedAt.toISOString()
      });
    }

    items.sort((a, b) => {
      if (a.isOverdue !== b.isOverdue) return a.isOverdue ? -1 : 1;
      const balDiff = new RegisteredBalanceDecimal(b.balanceAmountYuan)
        .minus(a.balanceAmountYuan)
        .toNumber();
      if (balDiff !== 0) return balDiff;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return {
      asOfDate,
      items,
      totals: {
        accountCount: items.length,
        outstandingCount,
        totalFundedYuan: totalFunded.toFixed(4),
        totalOffsetYuan: totalOffset.toFixed(4),
        totalRepaidYuan: totalRepaid.toFixed(4),
        totalReservedOffsetYuan: totalReservedOffset.toFixed(4),
        totalBalanceYuan: totalBalance.toFixed(4)
      }
    };
  }

  private async loadCompanyTransferLoanSnapshot(tx: Tx, actorId?: string): Promise<CompanyTransferLoanSnapshot> {
    const baseWhere: Prisma.CompanyTransferWhereInput = {
      kind: { in: ["loan", "repayment"] },
      status: { not: "abandoned" }
    };
    const rawRows =
      typeof tx.companyTransfer?.findMany === "function"
        ? await tx.companyTransfer.findMany({
            where: actorId
              ? (withDraftOwnerOnlyWhere(baseWhere, actorId, {
                  ownerFields: ["applicantUserId"]
                }) as Prisma.CompanyTransferWhereInput)
              : {
                  ...baseWhere,
                  status: { notIn: ["draft", "abandoned"] }
                },
            orderBy: [{ createdAt: "desc" }, { id: "asc" }]
          })
        : [];
    const nonAbandonedRows = rawRows.filter((row) => row.status !== "abandoned");
    const rows = actorId
      ? filterVisibleDraftRecords(nonAbandonedRows, {
          actorUserId: actorId,
          getStatus: (row) => row.status,
          getOwnerUserIds: (row) => [row.applicantUserId]
        })
      : nonAbandonedRows.filter((row) => row.status !== "draft");

    const transferIds = rows.map((r) => r.id);
    const projectIds = [
      ...new Set(
        rows.flatMap((r) =>
          [r.sourceProjectId, r.destinationProjectId].filter(
            (id): id is string => typeof id === "string" && id.length > 0
          )
        )
      )
    ];
    const companyIds = [
      ...new Set(
        rows.flatMap((r) =>
          [r.sourceCompanyId, r.destinationCompanyId, r.repaymentDebtorCompanyId].filter(
            (id): id is string => typeof id === "string" && id.length > 0
          )
        )
      )
    ];

    const regExecDelegate = (
      tx as unknown as {
        registeredCompanyTransferExecution?: {
          findMany?: (args: Record<string, unknown>) => Promise<
            Array<{
              transferId: string;
              status: string;
              amountCents: bigint;
            }>
          >;
        };
      }
    ).registeredCompanyTransferExecution;

    const [events, registeredExecutions, projects, companies] = await Promise.all([
      transferIds.length && typeof tx.companyTransferEvent?.findMany === "function"
        ? tx.companyTransferEvent.findMany({
            where: { transferId: { in: transferIds } },
            select: {
              transferId: true,
              kind: true,
              amountCents: true,
              returnedIncomingEventId: true
            }
          })
        : Promise.resolve([]),
      transferIds.length && typeof regExecDelegate?.findMany === "function"
        ? regExecDelegate.findMany({
            where: { transferId: { in: transferIds }, status: "confirmed" },
            select: { transferId: true, status: true, amountCents: true }
          })
        : Promise.resolve([]),
      projectIds.length && typeof tx.project?.findMany === "function"
        ? tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })
        : Promise.resolve([]),
      companyIds.length && typeof tx.companyEntity?.findMany === "function"
        ? tx.companyEntity.findMany({
            where: { id: { in: companyIds } },
            select: { id: true, name: true }
          })
        : Promise.resolve([])
    ]);

    const projectNameById = new Map(projects.map((p) => [p.id, p.name]));
    const companyNameById = new Map(companies.map((c) => [c.id, c.name]));
    const codeByTransferId = new Map(rows.map((r) => [r.id, r.code]));

    const eventsByTransferId = new Map<string, Array<(typeof events)[number]>>();
    for (const event of events) {
      const list = eventsByTransferId.get(event.transferId) ?? [];
      list.push(event);
      eventsByTransferId.set(event.transferId, list);
    }

    const regExecsByTransferId = new Map<string, Array<(typeof registeredExecutions)[number]>>();
    for (const exec of registeredExecutions) {
      const list = regExecsByTransferId.get(exec.transferId) ?? [];
      list.push(exec);
      regExecsByTransferId.set(exec.transferId, list);
    }

    const totalsByTransferId = new Map<
      string,
      {
        sent: bigint;
        received: bigint;
        returned: bigint;
        netReceived: bigint;
        inTransit: bigint;
        v2Confirmed: bigint;
      }
    >();

    const repaidByLoanId = new Map<string, bigint>();
    let totalLoanedCents = 0n;
    let totalRepaidCents = 0n;
    let totalInTransitCents = 0n;
    let loanRecordCount = 0;
    let repaymentRecordCount = 0;

    for (const row of rows) {
      const ownEvents = eventsByTransferId.get(row.id) ?? [];
      const ownRegExecs = regExecsByTransferId.get(row.id) ?? [];
      const v1 = transferTotals(ownEvents);
      const v2 = registeredExecutionTotals(ownRegExecs);
      const isV2 = (row.protocolVersion ?? 1) === 2;
      const combined = isV2
        ? {
            sent: v2.confirmed,
            received: v2.confirmed,
            returned: 0n,
            netReceived: v2.confirmed,
            inTransit: 0n,
            v2Confirmed: v2.confirmed
          }
        : {
            sent: v1.sent + v2.confirmed,
            received: v1.received + v2.confirmed,
            returned: v1.returned,
            netReceived: v1.netReceived + v2.confirmed,
            inTransit: v1.inTransit,
            v2Confirmed: v2.confirmed
          };
      totalsByTransferId.set(row.id, combined);

      totalInTransitCents += combined.inTransit;
      if (row.kind === "loan") {
        loanRecordCount += 1;
        totalLoanedCents += combined.received;
      } else if (row.kind === "repayment") {
        repaymentRecordCount += 1;
        if (row.originalTransferId) {
          totalRepaidCents += combined.netReceived;
          repaidByLoanId.set(
            row.originalTransferId,
            (repaidByLoanId.get(row.originalTransferId) ?? 0n) + combined.netReceived
          );
        }
      }
    }

    // Balance computation restricted to loan rows + loan-linked repayments so non-loan proxy repayments never distort internal loan balances
    const loanScopedRows = rows.filter(
      (r) => r.kind === "loan" || (r.kind === "repayment" && r.originalTransferId !== null)
    );
    const loanScopedIds = new Set(loanScopedRows.map((r) => r.id));
    const summarizedBalances = summarizeCompanyTransfers(
      loanScopedRows.map((r) => ({
        id: r.id,
        kind: r.kind,
        sourceCompanyId: r.sourceCompanyId,
        destinationCompanyId: r.destinationCompanyId,
        sourceProjectId: r.sourceProjectId,
        destinationProjectId: r.destinationProjectId,
        originalTransferId: r.originalTransferId,
        repaymentDebtorCompanyId: r.repaymentDebtorCompanyId,
        frozenParties: {
          source: {
            name:
              readFrozenPartyName(r.frozenParties, "source") ??
              companyNameById.get(r.sourceCompanyId) ??
              r.sourceCompanyId
          },
          destination: {
            name:
              readFrozenPartyName(r.frozenParties, "destination") ??
              companyNameById.get(r.destinationCompanyId) ??
              r.destinationCompanyId
          },
          ...(r.repaymentDebtorCompanyId
            ? {
                debtor: {
                  name:
                    readFrozenPartyName(r.frozenParties, "debtor") ??
                    companyNameById.get(r.repaymentDebtorCompanyId) ??
                    r.repaymentDebtorCompanyId
                }
              }
            : {})
        }
      })),
      events.filter((e) => loanScopedIds.has(e.transferId)),
      { includeOwn: true },
      registeredExecutions.filter((e) => loanScopedIds.has(e.transferId))
    );

    let netOutstandingBalanceCents = 0n;
    const companyBalances = summarizedBalances.map((b) => {
      const recCents = BigInt(b.receivableCents);
      if (recCents > 0n) {
        netOutstandingBalanceCents += recCents;
      }
      return {
        companyId: b.companyId,
        companyName: b.companyName,
        projectId: b.projectId,
        projectName: b.projectId
          ? projectNameById.get(b.projectId) ?? "关联项目"
          : "公司自有资金",
        receivableYuan: centsToYuan(b.receivableCents),
        payableYuan: centsToYuan(b.payableCents),
        inTransitYuan: centsToYuan(b.inTransitCents)
      };
    });

    let outstandingLoanCount = 0;
    const submittedTransferIds = rows
      .filter((row) => row.status === "submitted")
      .map((row) => row.id);
    const activeTransferApprovals = await loadActiveApprovalSummaries(
      tx,
      "company_transfer",
      submittedTransferIds,
      {
        projectIdByBusinessId: new Map(
          rows.map((row) => [row.id, row.sourceProjectId ?? row.destinationProjectId ?? null])
        ),
        prioritizeUserId: actorId
      }
    );
    const items: CompanyTransferLoanItem[] = rows.map((row) => {
      const totals = totalsByTransferId.get(row.id)!;
      const kind = row.kind as "loan" | "repayment";
      const sourceCompanyName =
        readFrozenPartyName(row.frozenParties, "source") ??
        companyNameById.get(row.sourceCompanyId) ??
        row.sourceCompanyId;
      const destinationCompanyName =
        readFrozenPartyName(row.frozenParties, "destination") ??
        companyNameById.get(row.destinationCompanyId) ??
        row.destinationCompanyId;
      const repaymentDebtorCompanyName = row.repaymentDebtorCompanyId
        ? readFrozenPartyName(row.frozenParties, "debtor") ??
          companyNameById.get(row.repaymentDebtorCompanyId) ??
          row.repaymentDebtorCompanyId
        : null;

      let repaidAgainstLoanYuan: string | null = null;
      let remainingLoanYuan: string | null = null;
      if (kind === "loan") {
        const repaidCents = repaidByLoanId.get(row.id) ?? 0n;
        const remainingCents =
          totals.received > repaidCents ? totals.received - repaidCents : 0n;
        if (remainingCents > 0n) {
          outstandingLoanCount += 1;
        }
        repaidAgainstLoanYuan = centsToYuan(repaidCents);
        remainingLoanYuan = centsToYuan(remainingCents);
      }

      return {
        id: row.id,
        code: row.code,
        kind,
        kindLabel: TRANSFER_LABELS[kind] ?? kind,
        protocolVersion: row.protocolVersion ?? 1,
        status: row.status,
        statusLabel: companyTransferStatusLabel({
          status: row.status,
          protocolVersion: row.protocolVersion ?? 1,
          amountCents: row.amountCents,
          sentCents: totals.sent,
          returnedCents: totals.returned,
          inTransitCents: totals.inTransit,
          v2ConfirmedCents: totals.v2Confirmed,
          voidedRemainingAmountCents: row.voidedRemainingAmountCents ?? 0n,
          requiresParallelRepaymentApproval: row.requiresParallelRepaymentApproval
        }),
        ...(row.status === "submitted" && activeTransferApprovals.get(row.id)
          ? {
              currentHandlerNames: activeTransferApprovals.get(row.id)!.currentHandlerNames,
              currentHandlerMode: activeTransferApprovals.get(row.id)!.currentHandlerMode,
              currentHandlerSubtitle: activeTransferApprovals.get(row.id)!.currentHandlerSubtitle,
              ...(activeTransferApprovals.get(row.id)!.myApprovalTurnState !== undefined
                ? {
                    myApprovalTurnState: activeTransferApprovals.get(row.id)!.myApprovalTurnState,
                    nodesAheadCount: activeTransferApprovals.get(row.id)!.nodesAheadCount ?? null,
                    myUpcomingNodeName: activeTransferApprovals.get(row.id)!.myUpcomingNodeName ?? null
                  }
                : {})
            }
          : {}),
        sourceCompanyId: row.sourceCompanyId,
        sourceCompanyName,
        destinationCompanyId: row.destinationCompanyId,
        destinationCompanyName,
        repaymentDebtorCompanyId: row.repaymentDebtorCompanyId,
        repaymentDebtorCompanyName,
        sourceProjectId: row.sourceProjectId,
        sourceProjectName: row.sourceProjectId
          ? projectNameById.get(row.sourceProjectId) ?? "关联项目"
          : "公司自有资金",
        destinationProjectId: row.destinationProjectId,
        destinationProjectName: row.destinationProjectId
          ? projectNameById.get(row.destinationProjectId) ?? "关联项目"
          : "公司自有资金",
        originalTransferId: row.originalTransferId,
        originalTransferCode: row.originalTransferId
          ? codeByTransferId.get(row.originalTransferId) ?? null
          : null,
        isLoanRepayment: kind === "repayment" && row.originalTransferId !== null,
        amountYuan: centsToYuan(row.amountCents),
        sentYuan: centsToYuan(totals.sent),
        receivedYuan: centsToYuan(totals.received),
        returnedYuan: centsToYuan(totals.returned),
        netReceivedYuan: centsToYuan(totals.netReceived),
        inTransitYuan: centsToYuan(totals.inTransit),
        repaidAgainstLoanYuan,
        remainingLoanYuan,
        reason: row.reason,
        excludedFromExternalTotals: true as const,
        detailRoute: `/公司互转台账?recordId=${encodeURIComponent(row.id)}`,
        createdAt: row.createdAt.toISOString()
      };
    });

    return {
      summary: {
        excludedFromExternalTotals: true as const,
        isolationNotice: INTERNAL_TRANSFER_ISOLATION_NOTICE,
        netOutstandingBalanceYuan: centsToYuan(netOutstandingBalanceCents),
        totalLoanedYuan: centsToYuan(totalLoanedCents),
        totalRepaidYuan: centsToYuan(totalRepaidCents),
        inTransitYuan: centsToYuan(totalInTransitCents),
        loanRecordCount,
        repaymentRecordCount,
        totalRecordCount: rows.length,
        outstandingLoanCount
      },
      companyBalances,
      items
    };
  }

  private buildBilateralMatches(
    outbound: OutboundSnapshot,
    inbound: InboundSnapshot
  ): LoanLedgerBilateralMatch[] {
    const matches: LoanLedgerBilateralMatch[] = [];

    for (const [counterpartyKey, outboundLedger] of outbound.ledgersByCounterpartyKey.entries()) {
      const outboundNet = new RegisteredBalanceDecimal(
        outboundLedger.summary.netRemainingPrincipalYuan
      );
      if (outboundNet.lte(0)) continue;

      const inboundLedger = inbound.ledgersByContributorKey.get(counterpartyKey);
      if (!inboundLedger) continue;

      const inboundNet = new RegisteredBalanceDecimal(
        inboundLedger.summary.netRemainingPrincipalYuan
      );
      if (inboundNet.lte(0)) continue;

      const inboundAvailable = new RegisteredBalanceDecimal(
        inboundLedger.summary.totalAvailableForFormalApplyYuan
      );
      const maxBilateralOffset = outboundNet.lte(inboundAvailable)
        ? outboundNet
        : inboundAvailable;

      const signedNetDiff = outboundNet.minus(inboundNet);
      const absNetDiff = signedNetDiff.abs();
      let netDiffDirection: BilateralNetDiffDirection = "balanced";
      let netDiffDirectionLabel = "双边持平";
      if (signedNetDiff.gt(0)) {
        netDiffDirection = "receivable";
        netDiffDirectionLabel = "净应收（对方多欠我们）";
      } else if (signedNetDiff.lt(0)) {
        netDiffDirection = "payable";
        netDiffDirectionLabel = "净应付（我们多欠对方）";
      }

      const outboundMeta = outbound.metaByCounterpartyKey.get(counterpartyKey);
      const inboundMeta = inbound.metaByContributorKey.get(counterpartyKey);
      const parsed = parseOutboundLoanCounterpartyKey(counterpartyKey);
      const counterpartyName =
        outboundMeta?.borrowerName ??
        inboundMeta?.contributorName ??
        (parsed.borrowerKind === "person" || parsed.borrowerKind === "other"
          ? parsed.value
          : counterpartyKey);

      matches.push({
        counterpartyKey,
        counterpartyKind: outboundMeta?.borrowerKind ?? parsed.borrowerKind,
        counterpartyName,
        outboundNetRemainingYuan: outboundNet.toFixed(4),
        inboundNetRemainingYuan: inboundNet.toFixed(4),
        inboundFormalReservedYuan: inboundLedger.summary.totalFormalReservedYuan,
        inboundAvailableForOffsetYuan: inboundAvailable.toFixed(4),
        maxBilateralOffsetYuan: maxBilateralOffset.toFixed(4),
        referenceNetDiffYuan: absNetDiff.toFixed(4),
        signedNetDiffYuan: signedNetDiff.toFixed(4),
        netDiffDirection,
        netDiffDirectionLabel,
        canCreateBilateralOffset: maxBilateralOffset.gt(0)
      });
    }

    matches.sort((a, b) => {
      const capDiff = new RegisteredBalanceDecimal(b.maxBilateralOffsetYuan)
        .minus(a.maxBilateralOffsetYuan)
        .toNumber();
      if (capDiff !== 0) return capDiff;
      const totalDiff = new RegisteredBalanceDecimal(b.outboundNetRemainingYuan)
        .plus(b.inboundNetRemainingYuan)
        .minus(a.outboundNetRemainingYuan)
        .minus(a.inboundNetRemainingYuan)
        .toNumber();
      if (totalDiff !== 0) return totalDiff;
      return a.counterpartyName.localeCompare(b.counterpartyName, "zh");
    });

    return matches;
  }
}
