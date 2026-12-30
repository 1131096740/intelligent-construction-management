import { fundBalanceWitnessBinding, fundBalanceWitnessFields, signFundBalanceWitness } from "./fund-balance-witness-signing";
import { fundBalanceCorrectionRoundMode } from "./fund-balance-correction-round-mode";
import { readRegisteredCompanyOwnedSources } from "./registered-company-owned-fund-source";
import { FundBalanceReviewNotificationService } from "./fund-balance-review-notification.service";
import { IndependentRejectionNotificationService } from "../approval/independent-rejection-notification.service";
import { readRegisteredFundAdvanceOrigins } from "./registered-fund-advance-origin";
import { availableRegisteredBalance, registeredPaymentSummaries } from "../payment/registered-payment-funding";
import { buildFundAccountHistoryDetails } from "./fund-account-history-details";
import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional, ServiceUnavailableException } from "@nestjs/common";
import { normalizeBusinessAmount, sumBusinessAmounts, requiredPastChinaDate, chinaDateOnly, FUND_ACCOUNT_READ_ROLE_KEYS, type RoleKey } from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction } from "../database/serializable-transaction";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { readFundReviewReceipt, makeFundReviewReceipt, fundReviewReceiptMetadata } from "./fund-account-receipt";
import { confirmApprovalSelfReview } from "../approval/approval-self-review";
import { snapshotApprovalSignature, withApprovalIdentity } from "../approval/approval-signature-snapshot";
import {
  assertCanWithdrawApprovalInstanceBeforeFirstApproval,
  canWithdrawApprovalInstanceBeforeFirstApproval
} from "../approval/approval-withdrawal-guard";
import { fundReviewerAvailable, fundReviewNodes, FUND_REVIEW_BUSINESS_TYPE, fundReviewDutyId, loadFundReviewDuty, resolveFundReviewIdentity } from "./fund-account-duty";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import {
  AbandonFundBalanceCorrectionDto,
  ConfirmFundBalanceDto,
  CorrectFundBalanceDto,
  RegisterFundBalanceDto,
  ResubmitFundBalanceCorrectionDto,
  UpdateFundBalanceCorrectionDraftDto
} from "./fund-account.dto";
import { ExportFundAccountLedgerQueryDto } from "./fund-account-ledger.dto";
import {
  FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES,
  type FundAccountLedgerBusinessKindFilter
} from "./fund-account-ledger-excel";
import { FundAccountLedgerExcelService } from "./fund-account-ledger-excel.service";
import { QueryUpwardRemittanceCompanyContextDto } from "./upward-remittance-company-context.dto";
import type { FundReceiptOpeningTreatment } from "./fund-receipt-opening-policy";

type Registration = Prisma.FundAccountBalanceRegistrationGetPayload<{ include: { sources: true } }>;
const normalizedOpeningPermission = (kind: string, roles: readonly RoleKey[]) => kind === "public_cash" ? roles.includes("comprehensive_director") : roles.includes("finance_staff");
function isDelegatedApplicantReturn(duty: Awaited<ReturnType<typeof resolveFundReviewIdentity>>, actorUserId: string): boolean {
  const isApplicant = actorUserId === duty.row.createdByUserId || actorUserId === duty.round.applicantUserId;
  if (!isApplicant) return false;
  return duty.identity.representedUserId !== actorUserId || duty.identity.viaAssignment || Boolean(duty.delegationId);
}
const READ_ROLES: readonly RoleKey[] = FUND_ACCOUNT_READ_ROLE_KEYS;
const MAX_FUND_ACCOUNT_SOURCE_BATCHES = 5000;
export const FUND_ACCOUNT_LEDGER_EXPORT_ROLE_KEYS: readonly RoleKey[] = [
  "finance_staff",
  "finance_director",
  "finance_accountant",
  "comprehensive_director",
  "chairman",
  "general_manager",
  "deputy_general_manager"
];

function parseLedgerFilterDate(raw: string | undefined, label: string): string {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return "";
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(trimmed)) {
    throw new BadRequestException(`${label}须为 YYYY-MM-DD 格式`);
  }
  try {
    if (chinaDateOnly(`${trimmed}T00:00:00+08:00`) !== trimmed) {
      throw new BadRequestException(`${label}不是有效的日历日期`);
    }
  } catch {
    throw new BadRequestException(`${label}不是有效的日历日期`);
  }
  return trimmed;
}

function parseLedgerFilterBoolean(raw: string | boolean | undefined, label: string): boolean {
  if (raw === undefined || raw === null || raw === "") return false;
  if (typeof raw === "boolean") return raw;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "" || normalized === "false" || normalized === "0") return false;
  if (normalized === "true" || normalized === "1") return true;
  throw new BadRequestException(`${label}筛选开关参数格式不正确`);
}

@Injectable()
export class FundAccountService {
  private readonly roles: CompanyRoleResolverService;
  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly auditLog: AuditService,
    @Optional() private readonly balanceReviewNotifications?: FundBalanceReviewNotificationService,
    @Optional() private readonly rejectionNotifications?: IndependentRejectionNotificationService,
    @Optional() private readonly ledgerExcel?: FundAccountLedgerExcelService) { this.roles = new CompanyRoleResolverService(prisma); }
  async list(actorUserId: string, includeSourceOwnership = false) {
    return this.loadAccountViews(actorUserId, includeSourceOwnership);
  }

  async getTabBadges(actorUserId: string) {
    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.authorize(tx, actorUserId, READ_ROLES);
      const canOperateFundTabs = roles.some(
        (role) =>
          role === "finance_staff" ||
          role === "finance_director" ||
          role === "comprehensive_director"
      );

      const [
        offlineBackfillsPending,
        cashReturnsPending,
        advancesPending,
        nonOpIncomesPending,
        companyPoolReceiptsPending,
        legacyDebtOffsetsPending,
        principalBackfillsPending,
        bankFeesPending,
        offlineBackfillsReturned,
        cashReturnsReturned,
        advancesReturned,
        nonOpIncomesReturned,
        companyPoolReceiptsReturned,
        principalBackfillsReturned,
        bankFeesReturned
      ] = await Promise.all([
        tx.offlinePaidBackfillRecord.count({ where: { status: "pending_review" } }),
        tx.projectCashReturnRegistration.count({ where: { status: "pending_review" } }),
        tx.registeredFundAdvanceReceipt.count({ where: { status: "pending_review" } }),
        tx.nonOperatingIncomeRegistration.count({ where: { status: "pending_review" } }),
        tx.companyPoolReceipt.count({ where: { status: "pending_review" } }),
        tx.contractLegacyDebtOffset.count({ where: { status: "pending_review" } }),
        tx.principalRepaymentBackfillRecord.count({ where: { status: "pending_review" } }),
        tx.bankFeeRegistration.count({ where: { status: "pending_review" } }),
        canOperateFundTabs
          ? tx.offlinePaidBackfillRecord.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.projectCashReturnRegistration.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.registeredFundAdvanceReceipt.count({
              where: {
                status: "returned",
                createdByUserId: actorUserId,
                companyOwned: null
              }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.nonOperatingIncomeRegistration.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.companyPoolReceipt.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.principalRepaymentBackfillRecord.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0),
        canOperateFundTabs
          ? tx.bankFeeRegistration.count({
              where: { status: "returned", createdByUserId: actorUserId }
            })
          : Promise.resolve(0)
      ]);

      return {
        offlineBackfills: { pending: offlineBackfillsPending, returned: offlineBackfillsReturned },
        cashReturns: { pending: cashReturnsPending, returned: cashReturnsReturned },
        advances: { pending: advancesPending, returned: advancesReturned },
        nonOpIncomes: { pending: nonOpIncomesPending, returned: nonOpIncomesReturned },
        companyPoolReceipts: {
          pending: companyPoolReceiptsPending,
          returned: companyPoolReceiptsReturned
        },
        legacyDebtOffsets: { pending: legacyDebtOffsetsPending },
        principalBackfills: {
          pending: principalBackfillsPending,
          returned: principalBackfillsReturned
        },
        bankFees: { pending: bankFeesPending, returned: bankFeesReturned }
      };
    });
  }

  async exportLedger(actorUserId: string, query: ExportFundAccountLedgerQueryDto = new ExportFundAccountLedgerQueryDto()) {
    const scopeKey = query.scopeKey?.trim() ?? "";
    const dateFrom = parseLedgerFilterDate(query.dateFrom, "开始日期");
    const dateTo = parseLedgerFilterDate(query.dateTo, "结束日期");
    if (dateFrom && dateTo && dateFrom > dateTo) {
      throw new BadRequestException("开始日期不能晚于结束日期");
    }
    const rawDirection = query.direction?.trim() ?? "";
    if (rawDirection !== "" && rawDirection !== "inflow" && rawDirection !== "outflow") {
      throw new BadRequestException("收支方向筛选项不正确");
    }
    const rawBusinessKindGroup = query.businessKindGroup?.trim() ?? "";
    if (!(FUND_ACCOUNT_LEDGER_BUSINESS_KIND_FILTER_VALUES as readonly string[]).includes(rawBusinessKindGroup)) {
      throw new BadRequestException("业务类型筛选项不正确");
    }
    const includeNonEffective = parseLedgerFilterBoolean(query.includeNonEffective, "未生效记录");
    const includeOpeningIncluded = parseLedgerFilterBoolean(query.includeOpeningIncluded, "已含期初记录");
    const keyword = query.keyword?.trim() ?? "";

    const view = await this.loadAccountViews(actorUserId, false, {
      scopeKey: scopeKey || undefined,
      includeProjects: false,
      allowedRoles: FUND_ACCOUNT_LEDGER_EXPORT_ROLE_KEYS
    });
    const accountLabel = scopeKey
      ? (view.accounts.find((account) => account.scopeKey === scopeKey)?.name ?? "资金账户")
      : "全部资金账户";
    const entries = view.accounts.flatMap((account) => account.ledgerEntries);
    const excelService =
      this.ledgerExcel ?? new FundAccountLedgerExcelService(this.prisma, this.auditLog);

    return excelService.exportLedger({
      entries,
      filters: {
        scopeKey,
        dateFrom,
        dateTo,
        direction: rawDirection,
        businessKindGroup: rawBusinessKindGroup as FundAccountLedgerBusinessKindFilter,
        keyword,
        includeNonEffective,
        includeOpeningIncluded
      },
      actorUserId,
      accountLabel
    });
  }

  async readUpwardRemittanceCompanyContext(
    actorUserId: string,
    query: QueryUpwardRemittanceCompanyContextDto
  ) {
    const companyEntityId = query.companyEntityId?.trim();
    if (!companyEntityId) {
      throw new BadRequestException("请选择收款我方公司");
    }
    const rawOccurredAt = query.occurredAt?.trim();
    let occurredOn: string | null = null;
    if (rawOccurredAt) {
      if (/^\d{4}-\d{2}-\d{2}$/u.test(rawOccurredAt)) {
        occurredOn = rawOccurredAt;
      } else {
        const parsed = new Date(rawOccurredAt);
        if (Number.isNaN(parsed.getTime())) {
          throw new BadRequestException("业务发生日期格式不正确");
        }
        occurredOn = chinaDateOnly(parsed);
      }
    }

    return runReadOnlyTransaction(this.prisma, async (tx) => {
      const roles = await this.authorize(tx, actorUserId, FUND_ACCOUNT_READ_ROLE_KEYS);
      const company = await tx.companyEntity.findUnique({
        where: { id: companyEntityId },
        select: { id: true, name: true, isActive: true }
      });
      if (!company) {
        throw new NotFoundException("收款我方公司不存在");
      }

      const scopeKey = `company:${companyEntityId}`;
      const account = await tx.registeredFundAccount.findUnique({
        where: { scopeKey },
        include: {
          registrations: {
            orderBy: { version: "desc" },
            select: {
              id: true,
              version: true,
              kind: true,
              status: true,
              asOfDate: true,
              balanceYuan: true
            }
          }
        }
      });

      const currentReg = account?.registrations.find((row) => row.status === "confirmed") ?? null;
      const pendingReview = Boolean(
        account?.registrations.some((row) => row.status === "pending_review")
      );
      const hasOpening = Boolean(currentReg);
      const asOfDate = currentReg?.asOfDate ?? null;
      const balanceKnown = currentReg?.balanceYuan !== null && currentReg?.balanceYuan !== undefined;
      const balanceYuan = currentReg?.balanceYuan?.toFixed(4) ?? null;

      const isFinanceDirector = roles.includes("finance_director");
      const isFinanceStaff = roles.includes("finance_staff");
      const canPostOpeningRole = isFinanceStaff || isFinanceDirector;
      const canHistoricalRole = isFinanceDirector;

      const dateAllowsPostOpening = !occurredOn || !asOfDate || occurredOn >= asOfDate;
      const dateAllowsHistorical = !occurredOn || !asOfDate || occurredOn <= asOfDate;

      const canRegisterPostOpening =
        hasOpening && balanceKnown && !pendingReview && canPostOpeningRole && dateAllowsPostOpening;
      const canRegisterHistorical =
        hasOpening && canHistoricalRole && dateAllowsHistorical;

      const allowedTreatments: FundReceiptOpeningTreatment[] = [];
      if (canRegisterPostOpening) allowedTreatments.push("post_opening_add");
      if (canRegisterHistorical) allowedTreatments.push("included_in_opening");

      let blockedReason: string | null = null;
      if (!hasOpening) {
        blockedReason =
          "收款公司尚未在「资金账户 → 各公司资金」登记期初，请先完成期初登记后再录入施工企业转我方";
      } else if (!canPostOpeningRole && !canHistoricalRole) {
        blockedReason = "当前岗位对施工企业向我方转款仅支持只读查看，无权入账";
      } else if (allowedTreatments.length === 0) {
        if (occurredOn && asOfDate && occurredOn <= asOfDate && !canHistoricalRole) {
          blockedReason =
            "发生日期不晚于账户核对日，归入期初余额仅限财务主管操作，出纳不可归入期初";
        } else if (occurredOn && asOfDate && occurredOn > asOfDate && (!balanceKnown || pendingReview)) {
          blockedReason =
            "收款公司账户存在待复核余额更正或当前余额未知，暂不可按「核对后实收（增加当前余额）」入账";
        } else if (!balanceKnown || pendingReview) {
          blockedReason =
            "收款公司账户存在待复核余额更正或当前余额未知，暂不可增加账户余额";
        }
      }

      const recommendedTreatment: FundReceiptOpeningTreatment | null =
        occurredOn && asOfDate && occurredOn < asOfDate
          ? canRegisterHistorical
            ? "included_in_opening"
            : null
          : occurredOn && asOfDate && occurredOn > asOfDate
            ? canRegisterPostOpening
              ? "post_opening_add"
              : null
            : canRegisterPostOpening
              ? "post_opening_add"
              : canRegisterHistorical
                ? "included_in_opening"
                : null;

      return {
        companyEntityId: company.id,
        companyName: company.name,
        companyActive: company.isActive,
        accountId: account?.id ?? null,
        scopeKey,
        hasOpening,
        currentRegistrationId: currentReg?.id ?? null,
        asOfDate,
        balanceKnown,
        balanceYuan,
        pendingReview,
        occurredOn,
        canRegisterPostOpening,
        canRegisterHistorical,
        allowedTreatments,
        recommendedTreatment,
        blockedReason
      };
    });
  }

  private async loadAccountViews(
    actorUserId: string,
    includeSourceOwnership = false,
    filter?: { scopeKey?: string; registrationId?: string; includeProjects?: boolean; allowedRoles?: readonly RoleKey[] }
  ) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const roles = await this.authorize(tx, actorUserId, filter?.allowedRoles ?? READ_ROLES);
      let targetScopeKey = filter?.scopeKey;
      if (!targetScopeKey && filter?.registrationId) {
        const targetRegistration = await tx.fundAccountBalanceRegistration.findUnique({
          where: { id: filter.registrationId },
          select: { accountId: true }
        });
        if (!targetRegistration) {
          return { accounts: [], projects: [], notice: "" };
        }
        const targetAccount = await tx.registeredFundAccount.findUnique({
          where: { id: targetRegistration.accountId },
          select: { scopeKey: true }
        });
        if (!targetAccount) {
          return { accounts: [], projects: [], notice: "" };
        }
        targetScopeKey = targetAccount.scopeKey;
      }
      const targetCompanyId = targetScopeKey?.startsWith("company:")
        ? targetScopeKey.slice("company:".length)
        : undefined;
      const includePublicCash = !targetScopeKey || targetScopeKey === "public_cash";

      const [allCompanies, persisted, allAccountNames] = await Promise.all([
        tx.companyEntity.findMany({ orderBy: { name: "asc" } }),
        tx.registeredFundAccount.findMany({
          ...(targetScopeKey ? { where: { scopeKey: targetScopeKey } } : {}),
          include: {
            registrations: { include: { sources: true } },
            publicCashCustody: { select: { currentCustodianId: true } }
          }
        }),
        targetScopeKey
          ? tx.registeredFundAccount.findMany({ select: { id: true, scopeKey: true, kind: true } })
          : Promise.resolve(undefined)
      ]);
      const companies = !targetScopeKey
        ? allCompanies
        : targetCompanyId
          ? allCompanies.filter(company => company.id === targetCompanyId)
          : [];
      const availableByAccount = new Map<string, Awaited<ReturnType<typeof availableRegisteredBalance>>>();
      for (const account of persisted) {
        const current = [...account.registrations].sort((a,b)=>b.version-a.version).find(row=>row.status === "confirmed");
        if (current) availableByAccount.set(account.id, await availableRegisteredBalance(tx, current));
      }
      const sourcesWithAdvanceHistory = persisted.some(account =>
        account.registrations.some(row => row.kind === "advance_receipt"));
      const origins = sourcesWithAdvanceHistory ? await readRegisteredFundAdvanceOrigins(tx,
        [...availableByAccount.values()].flatMap(available => available.sources.map(row => row.id))) : null;
      const ownership = includeSourceOwnership && sourcesWithAdvanceHistory
        ? await readRegisteredCompanyOwnedSources(tx, [...availableByAccount.values()]
          .flatMap(available => available.sources.filter(row => row.projectStatus !== "project").map(row => row.id))) : null;
      const payments = persisted.length
        ? await registeredPaymentSummaries(tx,{accountIds:persisted.map(row=>row.id)})
        : [];
      const roundIds = persisted.flatMap(account => account.registrations.map(row => row.approvalInstanceId).filter((id): id is string => Boolean(id)));
      const [approvalLogs, reviewerAvailable] = await Promise.all([
        roundIds.length ? tx.approvalActionLog.findMany({ where: { approvalInstanceId: { in: roundIds } }, orderBy: { createdAt: "asc" } }) : Promise.resolve([]),
        fundReviewerAvailable(tx)
      ]);
      const validPending = new Set<string>();
      const reviewable = new Set<string>();
      for (const row of persisted.flatMap(account => account.registrations).filter(row => row.status === "pending_review")) {
        try {
          if (!row.approvalInstanceId) continue;
          const loadedDuty = await loadFundReviewDuty(tx, fundReviewDutyId(row.approvalInstanceId), undefined, { readOnly: true });
          if (await canWithdrawApprovalInstanceBeforeFirstApproval(tx, loadedDuty.round)) {
            validPending.add(row.id);
          }
          const duty = await resolveFundReviewIdentity(tx, row.id, actorUserId, row.approvalInstanceId, false, undefined, { readOnly: true });
          if (!isDelegatedApplicantReturn(duty, actorUserId)) reviewable.add(row.id);
        } catch (error) { if (!(error instanceof ForbiddenException) && !(error instanceof ConflictException)) throw error; }
      }
      const actorIds = [...new Set(persisted.flatMap(account => account.registrations.flatMap(row => [row.createdByUserId, row.confirmedByUserId, row.closedByUserId].filter((id): id is string => Boolean(id)))))];
      const actors = actorIds.length ? await tx.user.findMany({ where: { id: { in: actorIds } }, select: { id: true, name: true } }) : [];
      const actorNameById = new Map(actors.map(actor => [actor.id, actor.name]));
      const actorName = (id: string | null) => (id ? actorNameById.get(id) : undefined) ?? "原登记人员";
      const scopes = [
        ...companies.map(company => ({ scopeKey: `company:${company.id}`, name: company.name, companyEntityId: company.id as string | null, kind: "company" as const, active: company.isActive })),
        ...(includePublicCash ? [{ scopeKey: "public_cash", name: "公共现金", companyEntityId: null, kind: "public_cash" as const, active: true }] : [])
      ];
      const historyDetails = await buildFundAccountHistoryDetails({
        tx,
        persisted,
        allAccountNames,
        scopes,
        companies: allCompanies,
        availableByAccount,
        approvalLogs,
        actorName,
        validPending,
        reviewable,
        reviewerAvailable,
        roles,
        actorUserId
      });
      const persistedByScope = new Map(persisted.map(account => [account.scopeKey, account]));
      const paymentsByAccountId = new Map<string, typeof payments>();
      for (const payment of payments) {
        if (payment.accountId) {
          const list = paymentsByAccountId.get(payment.accountId);
          if (list) list.push(payment);
          else paymentsByAccountId.set(payment.accountId, [payment]);
        }
      }
      const approvalLogsByInstanceId = new Map<string, Array<(typeof approvalLogs)[number]>>();
      for (const log of approvalLogs) {
        const list = approvalLogsByInstanceId.get(log.approvalInstanceId);
        if (list) list.push(log);
        else approvalLogsByInstanceId.set(log.approvalInstanceId, [log]);
      }
      const projects = filter?.includeProjects === false
        ? []
        : await tx.project.findMany({ where: { isActive: true }, select: { id: true, name: true } });
      return { accounts: scopes.map(scope => {
        const account = persistedByScope.get(scope.scopeKey);
        const history = [...(account?.registrations ?? [])].sort((a, b) => b.version - a.version);
        const current = history.find(row => row.status === "confirmed");
        const available = account ? availableByAccount.get(account.id) : undefined;
        const pendingReview = history.some(row => row.status === "pending_review");
        const isPublicCashCustodian = scope.kind === "public_cash" &&
          roles.includes("comprehensive_director") &&
          account?.publicCashCustody?.currentCustodianId === actorUserId;
        const isFinanceOperator = roles.includes("finance_staff") || roles.includes("finance_director");
        const canRegisterPostOpeningAdvance = scope.active && current?.balanceYuan != null && !pendingReview &&
          (scope.kind === "public_cash" ? isPublicCashCustodian : isFinanceOperator);
        const canRegisterHistoricalAdvance = scope.active && Boolean(current) &&
          (scope.kind === "public_cash" ? (isPublicCashCustodian || isFinanceOperator) : isFinanceOperator);
        const canRegisterPostOpeningCashReturn = scope.kind === "public_cash" && scope.active &&
          current?.balanceYuan != null && !pendingReview && isPublicCashCustodian;
        const canRegisterHistoricalCashReturn = scope.kind === "public_cash" && scope.active &&
          Boolean(current) && (isPublicCashCustodian || isFinanceOperator);
        const accountPayments = account ? (paymentsByAccountId.get(account.id) ?? []) : [];
        return { ...scope, label: "系统登记余额", balanceYuan: available?.balanceYuan?.toFixed(4) ?? null,
          currentRegistrationId: current?.id ?? null, asOfDate: current?.asOfDate ?? null,
          custodianLabel: scope.kind === "public_cash" ? "当前综合部主管" : "财务",
          registeredPayments: accountPayments,
          unallocatedPaymentAmountYuan: new Prisma.Decimal((available?.pendingAllocations.reduce((sum,row)=>sum+row.amountCents,0n)??0n).toString()).div(100).toFixed(4),
          heldTransferAmountYuan: historyDetails.heldTransferAmountByScope.get(scope.scopeKey) ?? "0.0000",
          ledgerEntries: historyDetails.ledgerEntriesByScope.get(scope.scopeKey) ?? [],
          sources: current && available ? this.availableSources(current,available).map(source => {
            const origin = origins?.get(source.id);
            return {
              ...source,
              ...(origin ? { originalContributorName: origin.contributorNameSnapshot } : {}),
              ...(includeSourceOwnership && scope.companyEntityId
                ? { isCompanyOwnedUnadvanced: ownership?.get(source.id) === scope.companyEntityId } : {}),
            };
          }) : [], projectBalances: this.projectBalances(available?.sources ?? [], available?.pendingAllocations ?? []), history: history.map(row => {
            const coveredSet = row.coveredExecutionIds?.length ? new Set(row.coveredExecutionIds) : null;
            const coveredPayments = coveredSet
              ? payments.filter(payment => coveredSet.has(payment.executionId))
              : [];
            const rowLogs = row.approvalInstanceId ? (approvalLogsByInstanceId.get(row.approvalInstanceId) ?? []) : [];
            const canOperateCorrection = roles.some(role => role === "finance_staff" || role === "finance_director");
            const isOwnDraftCorrection = row.kind === "correction" && row.status === "draft" && row.createdByUserId === actorUserId && canOperateCorrection;
            return { ...this.registrationView(row), coveredPayments, pendingConfiguration: row.status === "pending_review" && !reviewerAvailable, approvalEvidence: rowLogs.map(log => ({ actorUserId: log.actorUserId, representedUserId: log.representedUserId, action: log.action, signed: Boolean(log.signatureVersionIdSnapshot && log.signatureSha256Snapshot && log.signatureFileIdSnapshot), signatureVersionId: log.signatureVersionIdSnapshot, signedAt: log.createdAt.toISOString(), metadata: log.metadata })), createdByName: actorName(row.createdByUserId), confirmedByName: row.confirmedByUserId ? actorName(row.confirmedByUserId) : null, closedByName: row.closedByUserId ? actorName(row.closedByUserId) : null, canWithdraw: validPending.has(row.id) && row.createdByUserId === actorUserId && canOperateCorrection, canEditDraft: isOwnDraftCorrection, canResubmit: isOwnDraftCorrection && !pendingReview && current?.id === row.previousRegistrationId, canAbandon: isOwnDraftCorrection, canConfirm: reviewable.has(row.id), requiresSelfPassword: row.createdByUserId === actorUserId };
          }),
          isPublicCashCustodian,
          canRegisterBalance: !pendingReview && (roles.includes("finance_director") || (current ? roles.includes("finance_staff") : normalizedOpeningPermission(scope.kind, roles))),
          canRegisterOpening: !history.length && roles.some(role => scope.kind === "public_cash" ? role === "comprehensive_director" || role === "finance_director" : role === "finance_staff" || role === "finance_director"),
          canRequestCorrection: !pendingReview && Boolean(current) && roles.some(role => role === "finance_staff" || role === "finance_director"),
          canRegisterPostOpeningAdvance,
          canRegisterHistoricalAdvance,
          canRegisterAdvance: canRegisterPostOpeningAdvance || canRegisterHistoricalAdvance,
          canRegisterPostOpeningCashReturn,
          canRegisterHistoricalCashReturn,
          canRegisterCashReturn: canRegisterPostOpeningCashReturn || canRegisterHistoricalCashReturn,
          needsCustodianSetup: scope.kind === "public_cash" && Boolean(account) &&
            !account?.publicCashCustody?.currentCustodianId &&
            roles.includes("comprehensive_director"),
          canRecoverAdvance: scope.kind === "public_cash" ? (roles.includes("comprehensive_director") || isFinanceOperator) : isFinanceOperator,
          canRecoverCompanyOwned: scope.kind === "company" && roles.includes("finance_director"),
          canRegisterCompanyOwned: scope.kind === "company" && scope.active && current?.balanceYuan != null && !pendingReview && roles.includes("finance_director"),
          canRegisterBankFee: scope.kind === "company" && scope.active && Boolean(current) && isFinanceOperator,
          canReview: roles.includes("finance_director")
        };
      }), projects,
      notice: "仅为核对后的系统登记余额；不代表银行实时余额。期初已含的历史支出不再扣减；补录须明确期初归属。" };
    });
  }
  async readAccount(actorUserId: string, scopeKey: string) {
    const result = await this.loadAccountViews(actorUserId, false, {
      scopeKey,
      includeProjects: false
    });
    const account = result.accounts.find(account => account.scopeKey === scopeKey);
    if (!account) throw new NotFoundException("资金账户不存在，请刷新公司资料");
    return account;
  }
  async readRegistration(actorUserId: string, registrationId: string) {
    const result = await this.loadAccountViews(actorUserId, false, {
      registrationId,
      includeProjects: false
    });
    const row = result.accounts.flatMap(account => account.history).find(row => row.id === registrationId);
    if (!row) throw new NotFoundException("资金核对记录不存在，请刷新账户");
    return row;
  }
  async readReview(actorUserId: string, registrationId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const duty = await resolveFundReviewIdentity(tx, registrationId, actorUserId, undefined, false, undefined, { readOnly: true });
      if (isDelegatedApplicantReturn(duty, actorUserId)) throw new ForbiddenException("不能通过委托回流由更正申请人本人复核");
      const previous = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: duty.row.previousRegistrationId! }, include: { sources: true } });
      if (!previous) throw new ConflictException("原登记缺失，不能办理复核");
      const company = duty.account.companyEntityId ? await tx.companyEntity.findUnique({ where: { id: duty.account.companyEntityId } }) : null;
      const users = await tx.user.findMany({ where: { id: { in: [duty.row.createdByUserId, previous.createdByUserId, actorUserId, duty.identity.representedUserId] } }, select: { id: true, name: true } });
      const name = (id: string) => users.find(user => user.id === id)?.name ?? "原登记人员";
      const coveredPayments = await registeredPaymentSummaries(tx,{executionIds:duty.row.coveredExecutionIds??[]});
      const available = await availableRegisteredBalance(tx,previous);
      const row = { ...this.registrationView(duty.row), coveredPayments, createdByName: name(duty.row.createdByUserId), canConfirm: true, canWithdraw: duty.row.createdByUserId === actorUserId && duty.actorRoles.some(role => role === "finance_staff" || role === "finance_director"), requiresSelfPassword: duty.row.createdByUserId === actorUserId };
      const account = { scopeKey: duty.account.scopeKey, name: company?.name ?? "公共现金", kind: duty.account.kind, companyEntityId: duty.account.companyEntityId, active: company?.isActive ?? true, balanceYuan: available.balanceYuan?.toFixed(4) ?? null, currentRegistrationId: previous.id, asOfDate: previous.asOfDate, custodianLabel: duty.account.kind === "public_cash" ? "当前综合部主管" : "财务", sources: this.availableSources(previous,available), projectBalances: this.projectBalances(available.sources,available.pendingAllocations), history: [row, { ...this.registrationView(previous), createdByName: name(previous.createdByUserId), canConfirm: false, canWithdraw: false }], canRegisterOpening: false, canRegisterBalance: false, canRequestCorrection: false, canReview: true };
      const projectIds = [...new Set([...duty.row.sources, ...previous.sources].map(source => source.projectId).filter((id): id is string => Boolean(id)))];
      return { ...row, account, projects: projectIds.length ? await tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } }) : [] };
    });
  }
  async registerOpening(actorUserId: string, input: RegisterFundBalanceDto) {
    const normalized = this.normalize(input);
    const claimInitialCustody = input.claimInitialCustody === true;
    const fingerprint = this.fingerprint({
      ...normalized,
      kind: "opening",
      ...(claimInitialCustody ? { claimInitialCustody: true } : {})
    });
    return this.command(async tx => {
      const roles = await this.authorize(tx, actorUserId, normalized.scopeKey === "public_cash" ? ["comprehensive_director", "finance_director"] : ["finance_staff", "finance_director"]);
      const companyEntityId = await this.companyId(tx, normalized.scopeKey);
      const prior = await tx.fundAccountBalanceRegistration.findUnique({ where: { idempotencyKey: normalized.idempotencyKey }, include: { sources: true } });
      if (prior) return this.replay(prior, actorUserId, fingerprint);
      let account = await tx.registeredFundAccount.findUnique({ where: { scopeKey: normalized.scopeKey } });
      if (!account) account = await tx.registeredFundAccount.create({ data: { writeRevision: 0, scopeKey: normalized.scopeKey, kind: companyEntityId === null ? "public_cash" : "company", companyEntityId } });
      if ((await tx.fundAccountBalanceRegistration.findMany({ where: { accountId: account.id } })).length) throw new ConflictException("该账户已登记期初，请通过余额核对更正保留原记录");
      if (normalized.sources.some(source => source.previousSourceBatchId !== null)) throw new BadRequestException("期初来源不得关联其它登记来源");
      await this.validateProjects(tx, normalized.sources);
      const registration = await tx.fundAccountBalanceRegistration.create({ data: { ...this.registrationData(normalized), accountId: account.id, version: 1, kind: "opening", status: "confirmed", previousRegistrationId: null, payloadFingerprint: fingerprint, createdByUserId: actorUserId, confirmedByUserId: actorUserId, confirmedAt: new Date() } });
      const sources = await this.writeSources(tx, registration.id, normalized.sources);
      await this.audit(tx, actorUserId, "fund_account.opening.register", registration.id, { reason: normalized.reason, evidenceReference: normalized.evidenceReference, balanceYuan: normalized.balanceYuan, asOfDate: normalized.asOfDate });
      if (
        normalized.scopeKey === "public_cash" &&
        claimInitialCustody &&
        roles.includes("comprehensive_director") &&
        tx.publicCashCustody?.findUnique &&
        tx.publicCashCustody?.create &&
        tx.registeredFundAccount?.updateMany
      ) {
        const existingCustody = await tx.publicCashCustody.findUnique({ where: { accountId: account.id } });
        if (!existingCustody) {
          const startedRevision = account.writeRevision + 1;
          const updated = await tx.registeredFundAccount.updateMany({
            where: { id: account.id, writeRevision: account.writeRevision },
            data: { writeRevision: { increment: 1 } }
          });
          if (updated.count === 1) {
            await tx.publicCashCustody.create({
              data: {
                accountId: account.id,
                currentCustodianId: actorUserId,
                initialCustodianId: actorUserId,
                initialIdempotencyKey: `opening:${normalized.idempotencyKey}`,
                initialRevision: startedRevision
              }
            });
            await this.auditLog.record(tx, {
              actorUserId,
              action: "fund_account.cash_custody.claim_initial",
              businessType: "public_cash_custody",
              businessId: account.id,
              metadata: { custodianId: actorUserId, startedRevision, autoClaimedOnOpening: true }
            });
          }
        }
      }
      return this.registrationView({ ...registration, sources });
    });
  }
  async requestCorrection(actorUserId: string, input: CorrectFundBalanceDto) {
    const normalized = this.normalize(input);
    const coveredExecutionIds = [...(input.coveredExecutionIds ?? [])].sort();
    if (new Set(coveredExecutionIds).size !== coveredExecutionIds.length) throw new BadRequestException("核对已包含实付清单不能重复");
    const fingerprint = this.fingerprint({ ...normalized, kind: "correction", previousRegistrationId: input.previousRegistrationId, ...(input.coveredExecutionIds === undefined ? {} : { coveredExecutionIds }) });
    const result = await this.command(async tx => {
      await this.authorize(tx, actorUserId, ["finance_staff", "finance_director"]);
      const prior = await tx.fundAccountBalanceRegistration.findUnique({ where: { idempotencyKey: input.idempotencyKey }, include: { sources: true } });
      if (prior) return this.replay(prior, actorUserId, fingerprint);
      const account = await tx.registeredFundAccount.findUnique({ where: { scopeKey: input.scopeKey } });
      if (!account) throw new ConflictException("尚未登记期初，请先核对期初余额");
      const recorded = await tx.registeredPaymentFunding.findMany({ where: { accountId: account.id } });
      if (recorded.length && input.coveredExecutionIds === undefined) throw new BadRequestException("请明确本次核对余额已包含的实付清单；没有则确认空清单");
      const recordedIds = new Set(recorded.map(row => row.executionId));
      if (coveredExecutionIds.some(id => !recordedIds.has(id))) throw new BadRequestException("核对清单只能选择此资金账户已有的正式实付，不能添加来源成员");
      const versions = await tx.fundAccountBalanceRegistration.findMany({ where: { accountId: account.id }, include: { sources: true }, orderBy: { version: "desc" } });
      const current = versions.find(row => row.status === "confirmed");
      if (!current || current.id !== input.previousRegistrationId) throw new ConflictException("原登记已变化或不属于该账户，请刷新核对");
      if (versions.some(row => row.status === "pending_review")) throw new ConflictException("该账户已有待复核更正，请先完成复核");
      if (input.asOfDate < current.asOfDate) throw new BadRequestException("核对日期不能早于原有效登记，请核对资料");
      const currentSourceIds = new Set(current.sources.map(previous => previous.id));
      for (const source of normalized.sources) {
        if (currentSourceIds.size ? !source.previousSourceBatchId || !currentSourceIds.has(source.previousSourceBatchId) : source.previousSourceBatchId !== null) throw new BadRequestException("更正来源快照必须关联原登记来源，不得当作新到账或新本金");
      }
      await this.validateProjects(tx, normalized.sources);
      const registrationId = randomUUID();
      const nextVersion = Math.max(...versions.map(row => row.version)) + 1;
      const authority = await fundBalanceCorrectionRoundMode(tx);
      const audit = { previousRegistrationId: current.id, previousBalanceYuan: current.balanceYuan?.toFixed(4) ?? null,
        balanceYuan: normalized.balanceYuan, coveredExecutionIds, reason: normalized.reason, evidenceReference: normalized.evidenceReference };
      let legacyRoundId: string | undefined;
      let verifyRecipientLocks: ((roundId: string) => Promise<void>) | undefined;
      if (authority === "controlled") {
        const sourceCount = normalized.sources.length;
        const sourceDigest = createHash("sha256").update(normalized.sources.map((source, index) =>
          fundBalanceWitnessFields([String(index + 1), source.amountYuan, source.sourceStatus, source.sourceName,
            source.projectStatus, source.projectId, source.previousSourceBatchId])).join("|")).digest("hex");
        verifyRecipientLocks = await this.authorizeCorrectionRound(tx, registrationId, [actorUserId, account.id, current.id, registrationId, String(nextVersion),
          normalized.idempotencyKey, fingerprint, normalized.balanceYuan, normalized.asOfDate, normalized.evidenceReference,
          normalized.reconciliationNote, normalized.reason, coveredExecutionIds.join(","), String(sourceCount), sourceDigest]);
        await this.audit(tx, actorUserId, "fund_account.correction.request", registrationId,
          { ...audit, roundCreationProtocol: 1, sourceCount, sourceDigest });
      } else {
        const round = await tx.approvalInstance.create({ data: { flowType: "fund_account_balance_correction", businessType: FUND_REVIEW_BUSINESS_TYPE,
          businessId: registrationId, status: "in_progress", currentNodeIndex: 0, frozenNodes: fundReviewNodes(), applicantUserId: actorUserId } });
        legacyRoundId = round.id;
      }
      const row = await tx.fundAccountBalanceRegistration.create({ data: { id: registrationId, ...this.registrationData(normalized), coveredExecutionIds,
        accountId: account.id, version: nextVersion, kind: "correction", status: "pending_review", previousRegistrationId: current.id,
        ...(legacyRoundId ? { approvalInstanceId: legacyRoundId } : {}), payloadFingerprint: fingerprint, createdByUserId: actorUserId } });
      if (!row.approvalInstanceId) throw new Error("资金更正登记缺少同事务审批轮次");
      await verifyRecipientLocks?.(row.approvalInstanceId);
      const sources = await this.writeSources(tx, row.id, normalized.sources);
      if (authority === "legacy") await this.audit(tx, actorUserId, "fund_account.correction.request", row.id, audit);
      await this.balanceReviewNotifications?.queue(tx, row.id, row.approvalInstanceId, actorUserId, authority === "controlled");
      return this.registrationView({ ...row, sources });
    });
    void this.balanceReviewNotifications?.afterCommit();
    return result;
  }
  async confirmCorrection(actorUserId: string, registrationId: string, input: ConfirmFundBalanceDto) {
    if (!input.reviewNote?.trim()) throw new BadRequestException("请填写财务主管复核依据与结论");
    return this.reviewCommand(actorUserId, registrationId, input, "approve", async tx => {
      const priorReceipt = await readFundReviewReceipt(tx, actorUserId, registrationId, input, "approve");
      if (priorReceipt) return priorReceipt;
      const row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new ConflictException("该更正登记不存在，请刷新账户");
      if (row.approvalInstanceId !== input.expectedApprovalInstanceId) throw new ConflictException("复核轮次不匹配，请刷新后重试");
      if (row.status !== "pending_review") throw new ConflictException("该登记当前不可复核");
      const versions = await tx.fundAccountBalanceRegistration.findMany({ where: { accountId: row.accountId, status: "confirmed" }, orderBy: { version: "desc" } });
      if (versions[0]?.id !== row.previousRegistrationId) throw new ConflictException("有效余额已变化，请重新核对原登记");
      const prospective = await availableRegisteredBalance(tx, row);
      if (prospective.heldTransferAllocations.length && (prospective.balanceYuan === null ||
          prospective.heldTransferAllocations.some(hold => !hold.preservesSourceIdentity) ||
          prospective.sources.some(source => source.amountYuan.lt(0)))) {
        throw new ConflictException("待确认转款的余额或来源归属尚未保留，请重新核对");
      }
      if (prospective.balanceYuan !== null && prospective.balanceYuan.lt(0)) throw new ConflictException("本次已知核对金额不足以覆盖未包含的实际支出，请保留待复核并重新核对依据");
      const account = await tx.registeredFundAccount.findUnique({where:{id:row.accountId}});
      if (!account) throw new ConflictException("资金账户不存在，请刷新后核对");
      const touched = await tx.registeredFundAccount.updateMany({where:{id:account.id,writeRevision:account.writeRevision},data:{writeRevision:account.writeRevision+1}});
      if (touched.count !== 1) throw new ConflictException("资金实付或核对版本已变化，请刷新后继续复核");
      const receipt = await this.recordReview(tx, row.id, actorUserId, input, "approve");
      const confirmedAt = new Date();
      const updated = await tx.fundAccountBalanceRegistration.updateMany({ where: { id: row.id, status: "pending_review" }, data: { status: "confirmed", confirmedByUserId: actorUserId, confirmedAt, reviewNote: (input.reviewNote ?? "").trim() } });
      if (updated.count !== 1) throw new ConflictException("该更正已处理，请刷新账户");
      await this.audit(tx, actorUserId, "fund_account.correction.confirm", row.id, { previousRegistrationId: row.previousRegistrationId, reason: row.reason, reviewNote: (input.reviewNote ?? "").trim(), balanceYuan: row.balanceYuan?.toFixed(4) ?? null });
      return receipt;
    });
  }
  async returnCorrection(actorUserId: string, registrationId: string, input: ConfirmFundBalanceDto) {
    if (!input.reviewNote?.trim()) throw new BadRequestException("请填写退回原因，原登记金额和来源不会改变");
    let queuedRejection = false;
    const receipt = await this.reviewCommand(actorUserId, registrationId, input, "reject", async tx => {
      const priorReceipt = await readFundReviewReceipt(tx, actorUserId, registrationId, input, "reject");
      if (priorReceipt) return priorReceipt;
      const row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new ConflictException("该更正登记不存在，请刷新账户");
      if (row.approvalInstanceId !== input.expectedApprovalInstanceId) throw new ConflictException("复核轮次不匹配，请刷新后重试");
      if (row.status !== "pending_review") throw new ConflictException("只能退回尚未复核的更正登记");
      const receipt = await this.recordReview(tx, row.id, actorUserId, input, "reject");
      const closedAt = new Date();
      const updated = await tx.fundAccountBalanceRegistration.updateMany({ where: { id: row.id, status: "pending_review" }, data: { status: "returned", closedByUserId: actorUserId, closedAt, closeReason: (input.reviewNote ?? "").trim() } });
      if (updated.count !== 1) throw new ConflictException("该更正已处理，请刷新账户");
      await this.audit(tx, actorUserId, "fund_account.correction.return", row.id, { reason: (input.reviewNote ?? "").trim(), previousRegistrationId: row.previousRegistrationId });
      queuedRejection = await this.rejectionNotifications?.queueRejection(tx, {
        domain: "fund_ledger",
        reviewKind: "fund_balance_review",
        businessId: row.id,
        recipientUserId: row.createdByUserId,
        actorUserId,
        eventKey: `return:${row.version}`
      }) ?? false;
      return receipt;
    });
    if (queuedRejection) void this.rejectionNotifications?.afterCommit();
    return receipt;
  }
  async withdrawCorrection(actorUserId: string, registrationId: string, input: ConfirmFundBalanceDto) {
    const withdrawNote = (input.reviewNote ?? "").trim();
    return this.reviewCommand(actorUserId, registrationId, input, "withdraw", async tx => {
      const priorReceipt = await readFundReviewReceipt(tx, actorUserId, registrationId, input, "withdraw");
      if (priorReceipt) return priorReceipt;
      await this.authorize(tx, actorUserId, ["finance_staff", "finance_director"]);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FundAccountBalanceRegistration" WHERE "id" = ${registrationId} FOR UPDATE`);
      const row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new ConflictException("该更正登记不存在，请刷新账户");
      if (row.createdByUserId !== actorUserId) throw new ForbiddenException("仅原发起人可撤回尚未复核的更正");
      if (row.status !== "pending_review") throw new ConflictException("只能撤回尚未复核的更正登记");
      if (row.approvalInstanceId !== input.expectedApprovalInstanceId) throw new ConflictException("复核轮次不匹配，请刷新后重试");
      const receipt = await this.recordWithdrawal(tx, row, actorUserId, input);
      const updated = await tx.fundAccountBalanceRegistration.updateMany({
        where: { id: row.id, status: "pending_review" },
        data: { status: "draft", approvalInstanceId: null, closedByUserId: null, closedAt: null, closeReason: null }
      });
      if (updated.count !== 1) throw new ConflictException("该更正已处理，请刷新账户");
      await this.audit(tx, actorUserId, "fund_account.correction.withdraw", row.id, {
        reason: withdrawNote,
        previousRegistrationId: row.previousRegistrationId,
        status: "draft"
      });
      return receipt;
    });
  }
  async updateCorrectionDraft(actorUserId: string, registrationId: string, input: UpdateFundBalanceCorrectionDraftDto) {
    return this.command(async tx => {
      await this.authorize(tx, actorUserId, ["finance_staff", "finance_director"]);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FundAccountBalanceRegistration" WHERE "id" = ${registrationId} FOR UPDATE`);
      const row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new NotFoundException("该余额更正记录不存在，请刷新账户");
      if (row.createdByUserId !== actorUserId) throw new ForbiddenException("仅原发起人可编辑该余额更正草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的余额更正可编辑");
      const account = await tx.registeredFundAccount.findUnique({ where: { id: row.accountId } });
      if (!account) throw new ConflictException("资金账户不存在，请刷新账户");
      const updated = await this.applyCorrectionDraftFields(tx, account, row, input);
      await this.audit(tx, actorUserId, "fund_account.correction.draft.update", row.id, {
        previousRegistrationId: row.previousRegistrationId,
        balanceYuan: updated.balanceYuan?.toFixed(4) ?? null,
        asOfDate: updated.asOfDate,
        reason: updated.reason,
        evidenceReference: updated.evidenceReference
      });
      return this.registrationView(updated);
    });
  }
  async resubmitCorrectionDraft(actorUserId: string, registrationId: string, input: ResubmitFundBalanceCorrectionDto = {}) {
    const result = await this.command(async tx => {
      await this.authorize(tx, actorUserId, ["finance_staff", "finance_director"]);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FundAccountBalanceRegistration" WHERE "id" = ${registrationId} FOR UPDATE`);
      let row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new NotFoundException("该余额更正记录不存在，请刷新账户");
      if (row.createdByUserId !== actorUserId) throw new ForbiddenException("仅原发起人可重新提交该余额更正草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的余额更正可重新提交复核");
      const account = await tx.registeredFundAccount.findUnique({ where: { id: row.accountId } });
      if (!account) throw new ConflictException("资金账户不存在，请刷新账户");
      const versions = await tx.fundAccountBalanceRegistration.findMany({ where: { accountId: account.id }, include: { sources: true }, orderBy: { version: "desc" } });
      const current = versions.find(v => v.status === "confirmed");
      if (!current || current.id !== row.previousRegistrationId) throw new ConflictException("原有效登记已变化，请放弃本草稿并重新发起余额核对更正");
      if (versions.some(v => v.status === "pending_review")) throw new ConflictException("该账户已有待复核更正，请先完成复核");
      const hasEdits = input.asOfDate !== undefined || input.evidenceReference !== undefined || input.reconciliationNote !== undefined || input.reason !== undefined || input.sources !== undefined || input.balanceYuan !== undefined || input.coveredExecutionIds !== undefined;
      if (hasEdits) {
        row = await this.applyCorrectionDraftFields(tx, account, row, {
          balanceYuan: input.balanceYuan !== undefined ? input.balanceYuan : (row.balanceYuan?.toFixed(4) ?? null),
          asOfDate: input.asOfDate ?? row.asOfDate,
          evidenceReference: input.evidenceReference ?? row.evidenceReference,
          reconciliationNote: input.reconciliationNote ?? row.reconciliationNote,
          reason: input.reason ?? row.reason,
          sources: input.sources ?? row.sources.map(s => ({
            amountYuan: s.amountYuan.toFixed(4),
            sourceStatus: s.sourceStatus as "pending" | "known",
            sourceName: s.sourceName,
            projectStatus: s.projectStatus as "pending" | "project" | "company_daily",
            projectId: s.projectId,
            previousSourceBatchId: s.previousSourceBatchId
          })),
          coveredExecutionIds: input.coveredExecutionIds ?? row.coveredExecutionIds
        });
      } else if (row.asOfDate < current.asOfDate) {
        throw new BadRequestException("核对日期不能早于原有效登记，请修改草稿后再重提");
      }
      const authority = await fundBalanceCorrectionRoundMode(tx);
      if (authority === "controlled") {
        const nextVersion = Math.max(...versions.map(v => v.version)) + 1;
        const newRegistrationId = randomUUID();
        const coveredExecutionIds = row.coveredExecutionIds ?? [];
        const balanceYuanStr = row.balanceYuan?.toFixed(4) ?? null;
        const orderedSources = [...row.sources].sort((a, b) => a.lineNo - b.lineNo);
        const normalizedSources = orderedSources.map(s => ({
          amountYuan: s.amountYuan.toFixed(4),
          sourceStatus: s.sourceStatus,
          sourceName: s.sourceName,
          projectStatus: s.projectStatus,
          projectId: s.projectId,
          previousSourceBatchId: s.previousSourceBatchId
        }));
        const idempotencyKey = `resubmit:${row.id}:${nextVersion}`;
        const fingerprint = this.fingerprint({
          scopeKey: account.scopeKey,
          balanceYuan: balanceYuanStr,
          sources: normalizedSources,
          asOfDate: row.asOfDate,
          evidenceReference: row.evidenceReference,
          reconciliationNote: row.reconciliationNote,
          reason: row.reason,
          kind: "correction",
          previousRegistrationId: current.id,
          coveredExecutionIds
        });
        const sourceCount = normalizedSources.length;
        const sourceDigest = createHash("sha256").update(normalizedSources.map((source, index) =>
          fundBalanceWitnessFields([String(index + 1), source.amountYuan, source.sourceStatus, source.sourceName,
            source.projectStatus, source.projectId, source.previousSourceBatchId])).join("|")).digest("hex");

        const abandoned = await tx.fundAccountBalanceRegistration.updateMany({
          where: { id: row.id, status: "draft" },
          data: {
            status: "abandoned",
            approvalInstanceId: null,
            closedByUserId: actorUserId,
            closedAt: new Date(),
            closeReason: `草稿已重新提交，生成新版更正登记（v${nextVersion}）`
          }
        });
        if (abandoned.count !== 1) throw new ConflictException("该余额更正草稿状态已变化，请刷新后重试");

        const verifyRecipientLocks = await this.authorizeCorrectionRound(tx, newRegistrationId, [
          actorUserId, account.id, current.id, newRegistrationId, String(nextVersion),
          idempotencyKey, fingerprint, balanceYuanStr, row.asOfDate, row.evidenceReference,
          row.reconciliationNote, row.reason, coveredExecutionIds.join(","), String(sourceCount), sourceDigest
        ]);
        const requestAudit = {
          previousRegistrationId: current.id,
          previousBalanceYuan: current.balanceYuan?.toFixed(4) ?? null,
          balanceYuan: balanceYuanStr,
          coveredExecutionIds,
          reason: row.reason,
          evidenceReference: row.evidenceReference,
          resubmittedFromRegistrationId: row.id,
          roundCreationProtocol: 1,
          sourceCount,
          sourceDigest
        };
        await this.audit(tx, actorUserId, "fund_account.correction.request", newRegistrationId, requestAudit);

        const created = await tx.fundAccountBalanceRegistration.create({
          data: {
            id: newRegistrationId,
            balanceYuan: row.balanceYuan,
            asOfDate: row.asOfDate,
            evidenceReference: row.evidenceReference,
            reconciliationNote: row.reconciliationNote,
            reason: row.reason,
            idempotencyKey,
            coveredExecutionIds,
            accountId: account.id,
            version: nextVersion,
            kind: "correction",
            status: "pending_review",
            previousRegistrationId: current.id,
            payloadFingerprint: fingerprint,
            createdByUserId: actorUserId
          }
        });
        if (!created.approvalInstanceId) throw new Error("资金更正登记缺少同事务审批轮次");
        await verifyRecipientLocks(created.approvalInstanceId);
        const sources = await this.writeSources(tx, created.id, normalizedSources);
        await this.audit(tx, actorUserId, "fund_account.correction.resubmit", created.id, {
          previousRegistrationId: current.id,
          resubmittedFromRegistrationId: row.id,
          approvalInstanceId: created.approvalInstanceId,
          balanceYuan: balanceYuanStr,
          asOfDate: created.asOfDate,
          reason: created.reason,
          evidenceReference: created.evidenceReference
        });
        await this.balanceReviewNotifications?.queue(tx, created.id, created.approvalInstanceId, actorUserId, true);
        return this.registrationView({ ...created, sources });
      }

      const round = await tx.approvalInstance.create({
        data: {
          flowType: "fund_account_balance_correction",
          businessType: FUND_REVIEW_BUSINESS_TYPE,
          businessId: row.id,
          status: "in_progress",
          currentNodeIndex: 0,
          frozenNodes: fundReviewNodes(),
          applicantUserId: actorUserId
        }
      });
      const updated = await tx.fundAccountBalanceRegistration.updateMany({
        where: { id: row.id, status: "draft" },
        data: { status: "pending_review", approvalInstanceId: round.id, closedByUserId: null, closedAt: null, closeReason: null }
      });
      if (updated.count !== 1) throw new ConflictException("该余额更正草稿状态已变化，请刷新后重试");
      await this.audit(tx, actorUserId, "fund_account.correction.resubmit", row.id, {
        previousRegistrationId: row.previousRegistrationId,
        approvalInstanceId: round.id,
        balanceYuan: row.balanceYuan?.toFixed(4) ?? null,
        asOfDate: row.asOfDate,
        reason: row.reason,
        evidenceReference: row.evidenceReference
      });
      await this.balanceReviewNotifications?.queue(tx, row.id, round.id, actorUserId, false);
      return this.registrationView({ ...row, status: "pending_review", approvalInstanceId: round.id, closedByUserId: null, closedAt: null, closeReason: null });
    });
    void this.balanceReviewNotifications?.afterCommit();
    return result;
  }
  async abandonCorrectionDraft(actorUserId: string, registrationId: string, input: AbandonFundBalanceCorrectionDto = {}) {
    const abandonReason = input.reason?.trim() || null;
    return this.command(async tx => {
      await this.authorize(tx, actorUserId, ["finance_staff", "finance_director"]);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "FundAccountBalanceRegistration" WHERE "id" = ${registrationId} FOR UPDATE`);
      const row = await tx.fundAccountBalanceRegistration.findUnique({ where: { id: registrationId }, include: { sources: true } });
      if (!row || row.kind !== "correction") throw new NotFoundException("该余额更正记录不存在，请刷新账户");
      if (row.createdByUserId !== actorUserId) throw new ForbiddenException("仅原发起人可放弃该余额更正草稿");
      if (row.status !== "draft") throw new ConflictException("仅草稿状态的余额更正可放弃");
      const closedAt = new Date();
      const updated = await tx.fundAccountBalanceRegistration.updateMany({
        where: { id: row.id, status: "draft" },
        data: { status: "abandoned", approvalInstanceId: null, closedByUserId: actorUserId, closedAt, closeReason: abandonReason }
      });
      if (updated.count !== 1) throw new ConflictException("该余额更正草稿状态已变化，请刷新后重试");
      await this.audit(tx, actorUserId, "fund_account.correction.abandon", row.id, {
        previousRegistrationId: row.previousRegistrationId,
        reason: abandonReason
      });
      return this.registrationView({ ...row, status: "abandoned", approvalInstanceId: null, closedByUserId: actorUserId, closedAt, closeReason: abandonReason });
    });
  }
  private async applyCorrectionDraftFields(
    tx: Prisma.TransactionClient,
    account: { id: string; scopeKey: string },
    row: Registration,
    input: UpdateFundBalanceCorrectionDraftDto
  ): Promise<Registration> {
    const normalized = this.normalize({
      scopeKey: account.scopeKey,
      balanceYuan: input.balanceYuan ?? null,
      asOfDate: input.asOfDate,
      evidenceReference: input.evidenceReference,
      reconciliationNote: input.reconciliationNote,
      reason: input.reason,
      idempotencyKey: row.idempotencyKey,
      sources: input.sources
    });
    const coveredExecutionIds = [...(input.coveredExecutionIds ?? row.coveredExecutionIds ?? [])].sort();
    if (new Set(coveredExecutionIds).size !== coveredExecutionIds.length) {
      throw new BadRequestException("核对已包含实付清单不能重复");
    }
    const recorded = await tx.registeredPaymentFunding.findMany({ where: { accountId: account.id } });
    const recordedIds = new Set(recorded.map(item => item.executionId));
    if (coveredExecutionIds.some(id => !recordedIds.has(id))) {
      throw new BadRequestException("核对清单只能选择此资金账户已有的正式实付，不能添加来源成员");
    }
    const previous = row.previousRegistrationId
      ? await tx.fundAccountBalanceRegistration.findUnique({ where: { id: row.previousRegistrationId }, include: { sources: true } })
      : null;
    if (!previous || previous.status !== "confirmed") {
      throw new ConflictException("原有效登记已变化，请刷新账户");
    }
    if (normalized.asOfDate < previous.asOfDate) {
      throw new BadRequestException("核对日期不能早于原有效登记，请核对资料");
    }
    const previousSourceIds = new Set(previous.sources.map(item => item.id));
    for (const source of normalized.sources) {
      if (previousSourceIds.size ? !source.previousSourceBatchId || !previousSourceIds.has(source.previousSourceBatchId) : source.previousSourceBatchId !== null) {
        throw new BadRequestException("更正来源快照必须关联原登记来源，不得当作新到账或新本金");
      }
    }
    await this.validateProjects(tx, normalized.sources);
    const fingerprint = this.fingerprint({
      ...normalized,
      kind: "correction",
      previousRegistrationId: row.previousRegistrationId,
      coveredExecutionIds
    });
    const updatedRow = await tx.fundAccountBalanceRegistration.update({
      where: { id: row.id },
      data: {
        balanceYuan: normalized.balanceYuan === null ? null : new Prisma.Decimal(normalized.balanceYuan),
        asOfDate: normalized.asOfDate,
        evidenceReference: normalized.evidenceReference,
        reconciliationNote: normalized.reconciliationNote,
        reason: normalized.reason,
        coveredExecutionIds,
        payloadFingerprint: fingerprint
      }
    });
    await tx.fundAccountSourceBatch.deleteMany({ where: { registrationId: row.id } });
    const sources = await this.writeSources(tx, row.id, normalized.sources);
    return { ...updatedRow, sources };
  }
  private async recordWithdrawal(tx: Prisma.TransactionClient, row: Registration, actorUserId: string, input: ConfirmFundBalanceDto) {
    if (!row.approvalInstanceId || row.approvalInstanceId !== input.expectedApprovalInstanceId) throw new ConflictException("撤回轮次不匹配，请刷新后重试");
    const duty = await loadFundReviewDuty(tx, fundReviewDutyId(row.approvalInstanceId));
    if (duty.row.id !== row.id || duty.round.applicantUserId !== actorUserId) throw new ForbiddenException("只能撤回本人发起的本轮更正");
    await assertCanWithdrawApprovalInstanceBeforeFirstApproval(tx, duty.round);
    const updated = await tx.approvalInstance.updateMany({ where: { id: duty.round.id, status: { in: ["in_progress", "approval_pending"] } }, data: { status: "withdrawn" } });
    if (updated.count !== 1) throw new ConflictException("复核轮次已结束，不能撤回");
    const receipt = makeFundReviewReceipt(row, actorUserId, actorUserId, input, "withdraw", null);
    await tx.approvalActionLog.create({ data: { approvalInstanceId: duty.round.id, action: "withdraw", actorUserId, representedUserId: actorUserId, comment: (input.reviewNote ?? "").trim(), metadata: { nodeName: "财务主管余额核对复核", nodeIndex: 0, ...fundReviewReceiptMetadata(row.id, input, "withdraw", receipt) } } });
    return receipt;
  }
  private async recordReview(tx: Prisma.TransactionClient, registrationId: string, actorUserId: string, input: ConfirmFundBalanceDto, decision: "approve" | "reject") {
    const duty = await resolveFundReviewIdentity(tx, registrationId, actorUserId, input.expectedApprovalInstanceId);
    if (isDelegatedApplicantReturn(duty, actorUserId)) throw new ForbiddenException("不能通过委托回流由更正申请人本人复核");
    const selfReview = await confirmApprovalSelfReview({
      applicantUserId: duty.row.createdByUserId,
      actorUserId,
      actorRoleKeys: duty.actorRoles,
      approvedRoleKey: duty.identity.approvedRoleKey,
      representedUserId: duty.identity.representedUserId,
      viaAssignment: duty.identity.viaAssignment,
      originatorUserIds: [duty.row.createdByUserId, duty.round.applicantUserId],
      selfReviewReason: input.selfReviewReason,
      confirmationPassword: input.confirmationPassword,
      confirmPassword: password => this.auth.confirmPassword(actorUserId, password, tx)
    });
    const signature = decision === "approve" ? await snapshotApprovalSignature(tx, actorUserId, { required: true }) : null;
    const receipt = makeFundReviewReceipt(duty.row, actorUserId, duty.identity.representedUserId, input, decision, signature?.versionId ?? null);
    const decidedAt = new Date();
    if (duty.delegationEndsAt && duty.delegationEndsAt <= decidedAt) throw new ForbiddenException("委托已到期，请由当前有效职责人员办理");
    await tx.approvalActionLog.create({ data: await withApprovalIdentity(tx, { approvalInstanceId: duty.round.id, createdAt: decidedAt, action: decision, actorUserId, representedUserId: duty.identity.representedUserId, approvedRoleKey: duty.identity.approvedRoleKey, comment: (input.reviewNote ?? "").trim(), ...(signature ? { signatureFileIdSnapshot: signature.fileId, signatureSha256Snapshot: signature.sha256, signatureVersionIdSnapshot: signature.versionId } : {}), metadata: { nodeName: "财务主管余额核对复核", nodeIndex: 0, ...fundReviewReceiptMetadata(duty.row.id, input, decision, receipt), ...selfReview.metadata, ...(duty.delegationId ? { delegationId: duty.delegationId } : {}) } }, signature) });
    const nodes = fundReviewNodes();
    if (decision === "approve") nodes[0].approvedRoleKeys = ["finance_director"];
    const updated = await tx.approvalInstance.updateMany({ where: { id: duty.round.id, status: { in: ["in_progress", "approval_pending"] }, currentNodeIndex: 0 }, data: { status: decision === "approve" ? "approved" : "rejected", currentNodeIndex: decision === "approve" ? 1 : 0, frozenNodes: nodes } });
    if (updated.count !== 1) throw new ConflictException("该复核职责已处理，请刷新后重试");
    return receipt;
  }
  private normalize(input: RegisterFundBalanceDto) {
    let balanceYuan: string | null;
    let sources: Array<{ amountYuan: string; sourceStatus: string; sourceName: string | null; projectStatus: string; projectId: string | null; previousSourceBatchId: string | null }>;
    try {
      balanceYuan = normalizeBusinessAmount(input.balanceYuan ?? null);
      sources = input.sources.map(source => ({ amountYuan: normalizeBusinessAmount(source.amountYuan)!, sourceStatus: source.sourceStatus, sourceName: source.sourceName?.trim() || null, projectStatus: source.projectStatus, projectId: source.projectId?.trim() || null, previousSourceBatchId: source.previousSourceBatchId ?? null }));
    } catch { throw new BadRequestException("金额请填写非负数字，最多保留四位小数，未知余额留空"); }
    if (sources.length > MAX_FUND_ACCOUNT_SOURCE_BATCHES) {
      throw new BadRequestException(`单次核对登记的资金来源批次不能超过 ${MAX_FUND_ACCOUNT_SOURCE_BATCHES} 条，请清理余额为 0 的历史来源批次后再提交`);
    }
    if (sources.some(source => !["pending", "known"].includes(source.sourceStatus) || !["pending", "project", "company_daily"].includes(source.projectStatus) || source.amountYuan === null || (source.sourceStatus === "known") !== Boolean(source.sourceName) || (source.projectStatus === "project") !== Boolean(source.projectId))) throw new BadRequestException("请分别核对资金来源和项目归属，未知项选择待核对");
    try {
      if (balanceYuan === null ? sources.length > 0 : sumBusinessAmounts(sources.map(source => source.amountYuan)) !== balanceYuan) throw new Error("unbalanced reconciliation");
    } catch { throw new BadRequestException("来源金额合计须等于核对余额；余额未知时不要填写来源金额"); }
    for (const text of [input.evidenceReference, input.reconciliationNote, input.reason, input.idempotencyKey]) if (!text?.trim()) throw new BadRequestException("请填写核对依据、核对说明、原因及重试凭据");
    try {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.asOfDate)) throw new Error("date-only reconciliation required");
      requiredPastChinaDate(input.asOfDate, "核对日期");
    } catch { throw new BadRequestException("核对日期请填写真实且不晚于北京时间今天的日期"); }
    return { scopeKey: input.scopeKey, balanceYuan, sources, asOfDate: input.asOfDate, evidenceReference: input.evidenceReference.trim(), reconciliationNote: input.reconciliationNote.trim(), reason: input.reason.trim(), idempotencyKey: input.idempotencyKey };
  }
  private registrationData(input: ReturnType<FundAccountService["normalize"]>) {
    return { coveredExecutionIds: [] as string[], balanceYuan: input.balanceYuan === null ? null : new Prisma.Decimal(input.balanceYuan), asOfDate: input.asOfDate, evidenceReference: input.evidenceReference, reconciliationNote: input.reconciliationNote, reason: input.reason, idempotencyKey: input.idempotencyKey };
  }
  private async companyId(tx: Prisma.TransactionClient, scopeKey: string) {
    if (scopeKey === "public_cash") return null;
    if (!scopeKey.startsWith("company:")) throw new BadRequestException("请选择公司资金或公共现金");
    const company = await tx.companyEntity.findUnique({ where: { id: scopeKey.slice(8) } });
    if (!company) throw new BadRequestException("所选公司不存在，请刷新公司资料");
    return company.id;
  }
  private async authorize(tx: Prisma.TransactionClient, actor: string, allowed: readonly RoleKey[]) {
    let roles: RoleKey[];
    try { roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actor); }
    catch { throw new ForbiddenException("当前账号缺少有效公司级资金岗位"); }
    if (!roles.some(role => allowed.includes(role))) throw new ForbiddenException("当前公司级岗位无权办理该资金事项");
    return roles;
  }
  private async authorizeCorrectionRound(tx: Prisma.TransactionClient, registrationId: string, fields: readonly (string | null)[]) {
    const keyValue = process.env.FUND_BALANCE_CORRECTION_WITNESS_KEY;
    if (!keyValue || !/^[a-f0-9]{64}$/u.test(keyValue)) {
      throw new ServiceUnavailableException("资金更正审批轮次授权未配置");
    }
    const binding = await fundBalanceWitnessBinding(tx);
    const scope = [binding.database, binding.role, binding.xid, binding.backend];
    const sign = (payload: readonly (string | null)[]) => signFundBalanceWitness(keyValue, payload);
    const proof = sign(["fund_balance_correction_round_v1", ...scope, binding.expires, ...fields]);
    await tx.$queryRaw`SELECT set_config('jg.fund_balance_correction_witness', ${binding.expires + ":" + proof}, true)`;
    return async (roundId: string) => {
      const [observed] = await tx.$queryRaw<Array<{ proof: string | null }>>`
        SELECT current_setting('jg.fund_balance_correction_recipient_locks', true) AS proof`;
      const expected = sign(["fund_balance_correction_recipient_locks_v1", ...scope, registrationId, roundId]);
      if (!observed?.proof || !/^[a-f0-9]{64}$/u.test(observed.proof) ||
          !timingSafeEqual(Buffer.from(observed.proof, "hex"), Buffer.from(expected, "hex"))) {
        throw new ServiceUnavailableException("资金更正收件人锁定证明不可用");
      }
    };
  }
  private async validateProjects(tx: Prisma.TransactionClient, sources: ReturnType<FundAccountService["normalize"]>["sources"]) {
    const projectIds = new Set<string>();
    for (const source of sources) {
      if (source.projectId) projectIds.add(source.projectId);
    }
    for (const projectId of projectIds) {
      if (!await tx.project.findUnique({ where: { id: projectId } })) throw new BadRequestException("来源所属项目不存在，请核对原始资料");
    }
  }
  private async writeSources(tx: Prisma.TransactionClient, registrationId: string, sources: ReturnType<FundAccountService["normalize"]>["sources"]) {
    const rows = [];
    for (const [index, source] of sources.entries()) rows.push(await tx.fundAccountSourceBatch.create({ data: { registrationId, lineNo: index + 1, amountYuan: new Prisma.Decimal(source.amountYuan), sourceStatus: source.sourceStatus, sourceName: source.sourceName, projectStatus: source.projectStatus, projectId: source.projectId, previousSourceBatchId: source.previousSourceBatchId } }));
    return rows;
  }
  private availableSources(original: Registration, available: Awaited<ReturnType<typeof availableRegisteredBalance>>) {
    const originalById = new Map(original.sources.map(row => [row.id, row]));
    const pendingSourceIds = new Set<string>();
    for (const row of available.pendingAllocations) {
      for (const sourceId of row.candidateSourceIds) pendingSourceIds.add(sourceId);
    }
    return available.sources.map(source => ({
      ...this.sourceView(source),
      reconciledAmountYuan: originalById.get(source.id)?.amountYuan.toFixed(4) ?? null,
      ...(pendingSourceIds.has(source.id) ? { amountYuan: null, pendingAllocation: true } : { pendingAllocation: false })
    }));
  }
  private projectBalances(sources: Registration["sources"], pending: Array<{amountCents:bigint;candidateSourceIds:string[]}> = []) {
    const keyFor = (source: Registration["sources"][number]) => JSON.stringify([source.projectStatus, source.projectId]);
    const sourceKeyById = new Map<string, string>();
    const groups = new Map<string, {projectStatus:string;projectId:string|null;amountYuan:string|null;pendingAllocation:boolean}>();
    for (const source of sources) {
      const key = keyFor(source);
      sourceKeyById.set(source.id, key);
      const group = groups.get(key);
      groups.set(key, { projectStatus: source.projectStatus, projectId: source.projectId, amountYuan: sumBusinessAmounts([group?.amountYuan ?? "0", source.amountYuan.toFixed(4)])!, pendingAllocation: false });
    }
    for (const allocation of pending) {
      const keys = new Set<string>();
      for (const candidateId of allocation.candidateSourceIds) {
        const key = sourceKeyById.get(candidateId);
        if (key !== undefined) keys.add(key);
      }
      if (keys.size === 1) {
        const group = groups.get([...keys][0])!;
        if (group.amountYuan !== null) group.amountYuan = new Prisma.Decimal(group.amountYuan).minus(new Prisma.Decimal(allocation.amountCents.toString()).div(100)).toFixed(4);
      } else for (const key of keys) { const group = groups.get(key)!; group.amountYuan = null; group.pendingAllocation = true; }
    }
    return [...groups.values()].map(group => ({ projectStatus: group.projectStatus, projectId: group.projectId, amountYuan: group.amountYuan }));
  }
  private sourceView(source: Registration["sources"][number]) { return { ...source, amountYuan: source.amountYuan.toFixed(4) }; }
  private registrationView(row: Registration) { return { id: row.id, coveredExecutionIds: row.coveredExecutionIds ?? [], version: row.version, kind: row.kind, status: row.status, previousRegistrationId: row.previousRegistrationId, approvalInstanceId: row.approvalInstanceId, balanceYuan: row.balanceYuan?.toFixed(4) ?? null, asOfDate: row.asOfDate, evidenceReference: row.evidenceReference, reconciliationNote: row.reconciliationNote, reason: row.reason, reviewNote: row.reviewNote ?? null, closedByUserId: row.closedByUserId, closedAt: row.closedAt?.toISOString() ?? null, closeReason: row.closeReason, createdByUserId: row.createdByUserId, confirmedByUserId: row.confirmedByUserId, confirmedAt: row.confirmedAt?.toISOString() ?? null, sources: row.sources.map(source => this.sourceView(source)) }; }
  private replay(prior: Registration, actor: string, fingerprint: string) { if (prior.createdByUserId !== actor || prior.payloadFingerprint !== fingerprint) throw new ConflictException("重试凭据已用于另一份登记，请核对原登记"); return this.registrationView(prior); }
  private fingerprint(value: unknown) { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
  private audit(tx: Prisma.TransactionClient, actorUserId: string, action: string, businessId: string, metadata: Prisma.InputJsonObject) { return this.auditLog.record(tx, { actorUserId, action, businessType: "fund_account_balance", businessId, metadata }); }
  private async reviewCommand<T>(actor: string, id: string, input: ConfirmFundBalanceDto, action: "approve" | "reject" | "withdraw", run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T | Awaited<ReturnType<typeof readFundReviewReceipt>>> {
    try { return await this.prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || !["P2002", "P2034"].includes(error.code)) throw error;
      // The failed transaction has ended. Only a fresh committed receipt may
      // resolve a lost concurrent response; never retry the write closure.
      const receipt = await this.prisma.$transaction(tx => readFundReviewReceipt(tx, actor, id, input, action));
      if (receipt) return receipt;
      throw new ConflictException("资金复核已变化，请保留原办理凭据核对重试");
    }
  }
  private async command<T>(run: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    try { return await this.prisma.$transaction(run, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable }); }
    catch (error) { if (error instanceof Prisma.PrismaClientKnownRequestError && ["P2002", "P2034"].includes(error.code)) throw new ConflictException("资金登记已变化，请刷新核对；重试请保留原凭据"); throw error; }
  }
}
