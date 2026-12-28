import { workItemNoticeAt } from "../me/work-item-notice-order";
import { BANK_FEE_COST_ATTRIBUTION_LABEL, bankFeeCategoryLabel } from "@jiangkong/shared-domain";
import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import { currentFundTransferDuty, fundTransferCashAccess, fundTransferDutyLabel, FUND_TRANSFER_TARGET } from "./fund-account-transfer-duty";
import type { WorkItem } from "../me/me.service";
import { FUND_REVIEW_BUSINESS_TYPE, currentFundCompanyRoles, fundReviewDutyId, fundReviewerAvailable, loadFundReviewDuty, resolveFundReviewIdentity } from "./fund-account-duty";

export const FUND_HISTORICAL_RECEIPT_WORK_ITEM_TYPES = [
  "project_cash_return",
  "fund_advance_receipt",
  "non_operating_income",
  "offline_paid_backfill",
  "principal_repayment_backfill",
  "bank_fee_registration",
  "outbound_loan_backfill",
  "outbound_loan_repayment",
  "loan_bilateral_offset",
  "contract_legacy_debt_offset",
  "company_pool_receipt"
] as const;

async function loadApplicantNames(
  tx: { user?: { findMany?: (args: { where: { id: { in: string[] } }; select: { id: true; name: true } }) => Promise<Array<{ id: string; name: string }>> } },
  ids: Array<string | null | undefined>
): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id): id is string => typeof id === "string" && id.length > 0))];
  if (!unique.length || typeof tx.user?.findMany !== "function") return new Map();
  const users = await tx.user.findMany({ where: { id: { in: unique } }, select: { id: true, name: true } });
  return new Map(users.map(user => [user.id, user.name]));
}

/** Current duty projection only. No task records or balance mutations. */
export async function fundReviewWorkItems(prisma: PrismaService, userId: string, mode: "pending" | "started" | "delegated" = "pending"): Promise<WorkItem[]> {
  if (!prisma.fundAccountBalanceRegistration?.findMany) return [];
  return prisma.$transaction(async tx => {
    if (mode === "started" && !(await currentFundCompanyRoles(tx, userId)).some(role => role === "finance_staff" || role === "finance_director")) return [];
    const rows = await tx.fundAccountBalanceRegistration.findMany({
      where: { kind: "correction", status: "pending_review", ...(mode === "started" ? { createdByUserId: userId } : {}) },
      orderBy: { createdAt: "desc" },
      select: { id: true, approvalInstanceId: true, balanceYuan: true, createdByUserId: true, createdAt: true }
    });
    const applicantNames = await loadApplicantNames(tx, rows.map(row => row.createdByUserId));
    const items: WorkItem[] = [];
    for (const row of rows) {
      try {
        if (!row.approvalInstanceId) continue;
        const duty = mode === "started"
          ? await loadFundReviewDuty(tx, fundReviewDutyId(row.approvalInstanceId), undefined, { readOnly: true })
          : await resolveFundReviewIdentity(tx, row.id, userId, row.approvalInstanceId, false, undefined, { readOnly: true });
        if (mode === "delegated" && (!("delegationId" in duty) || !duty.delegationId)) continue;
        const company = duty.account.companyEntityId ? await tx.companyEntity.findUnique({ where: { id: duty.account.companyEntityId }, select: { name: true } }) : null;
        const waiting = mode === "started" && !(await fundReviewerAvailable(tx));
        items.push({ [workItemNoticeAt]: row.createdAt, id: `fund-review:${duty.round.id}`, type: "approval", actionGroup: "review", businessType: FUND_REVIEW_BUSINESS_TYPE, businessId: row.id,
          title: `${company?.name ?? "公共现金"}余额核对更正`, payerName: company?.name ?? (duty.account.kind === "public_cash" ? "公共现金" : null), projectName: duty.account.kind === "public_cash" ? "公共现金" : "公司登记余额", businessCode: "余额核对更正",
          amountText: row.balanceYuan === null ? "余额待核对" : `核对余额 ¥${row.balanceYuan.toFixed(4)}`, currentNode: waiting ? "财务主管待配置" : "财务主管余额核对复核", stayedText: "",
          nextAction: mode === "started" ? "查看原单及复核状态" : "复核余额更正", targetPath: mode === "started" ? "/资金账户" : `/资金余额复核/${encodeURIComponent(row.id)}`, tone: mode === "started" ? "primary" : "warning",
          applicantName: applicantNames.get(row.createdByUserId) ?? "经办人", canHandle: mode !== "started" });
      } catch (error) { if (!(error instanceof ForbiddenException) && !(error instanceof ConflictException)) throw error; }
    }
    return items;
  });
}

export async function fundTransferWorkItems(prisma: PrismaService, userId: string): Promise<WorkItem[]> {
  if (!prisma.registeredFundTransfer?.findMany) return [];
  return prisma.$transaction(async tx => {
    const roles = await currentFundCompanyRoles(tx, userId);
    if (!roles.some(role => role === "finance_staff" || role === "finance_director" || role === "comprehensive_director")) return [];
    const cashAccount = await tx.registeredFundAccount.findUnique({where: {scopeKey: "public_cash"}, select: {id: true}});
    const cash = await fundTransferCashAccess(tx, userId, cashAccount?.id ?? null);
    const rows = await tx.registeredFundTransfer.findMany({
      where: {status: {in: ["pending_receipt", "rejected_held"]}},
      select: {id: true, status: true, revision: true, amountYuan: true, createdAt: true, createdByUserId: true,
        sourceAccount: {select: {kind: true, company: {select: {name: true}}}},
        destinationAccount: {select: {kind: true, company: {select: {name: true}}}},
        actions: {orderBy: {revision: "desc"}, take: 1, select: {createdAt: true}}}
    });
    const applicantNames = await loadApplicantNames(tx, rows.map(row => row.createdByUserId));
    return rows.flatMap(row => {
      const duty = currentFundTransferDuty(row, userId, roles, cash);
      if (!duty) return [];
      const action = fundTransferDutyLabel(duty);
      const company = row.sourceAccount.company?.name ?? row.destinationAccount.company?.name;
      const payerName = row.sourceAccount.kind === "public_cash" ? "公共现金" : (row.sourceAccount.company?.name ?? null);
      const payeeName = row.destinationAccount.kind === "public_cash" ? "公共现金" : (row.destinationAccount.company?.name ?? null);
      const isResolveRejection = duty === "resolve_rejection";
      return [{
        [workItemNoticeAt]: row.actions[0]?.createdAt ?? row.createdAt,
        id: `fund-transfer:${row.id}:${row.revision}`,
        type: isResolveRejection ? "draft" : "approval",
        actionGroup: isResolveRejection ? "supplement" : "review",
        businessType: "registered_fund_transfer", businessId: row.id, businessCode: "资金账户转款",
        title: action, payerName, payeeName, projectName: company ?? "资金账户", amountText: `${row.amountYuan.toFixed(4)} 元`,
        currentNode: action, nextAction: action, stayedText: "", targetPath: FUND_TRANSFER_TARGET,
        tone: isResolveRejection ? "danger" : "warning",
        applicantName: applicantNames.get(row.createdByUserId) ?? "经办人", canHandle: true
      }];
    });
  });
}

function formatDecimalAmountText(value: { toFixed: (digits?: number) => string } | string | number): string {
  const raw = typeof value === "object" && value !== null && typeof value.toFixed === "function"
    ? value.toFixed(4)
    : String(value);
  const trimmed = raw.replace(/(\.\d*?[1-9])0+$/u, "$1").replace(/\.0+$/u, ".00");
  return `¥${trimmed}`;
}

/**
 * 资金账户三类历史收款（项目现金回流、垫资/借款、营业外收入）、线下已付补录与已归还本金补录待办投影：
 * - 财务主管：所有 pending_review 单据进入「待复核（review）」分组；
 * - 经办人（出纳等）：本人被退回的 returned 单据进入「待补资料（supplement）」分组。
 */
export async function fundHistoricalReceiptWorkItems(
  prisma: PrismaService,
  userId: string
): Promise<WorkItem[]> {
  if (!prisma || typeof prisma.$transaction !== "function") return [];
  const hasAnyModel = Boolean(
    prisma.projectCashReturnRegistration?.findMany ||
    prisma.registeredFundAdvanceReceipt?.findMany ||
    prisma.nonOperatingIncomeRegistration?.findMany ||
    prisma.offlinePaidBackfillRecord?.findMany ||
    prisma.principalRepaymentBackfillRecord?.findMany ||
    prisma.bankFeeRegistration?.findMany ||
    prisma.outboundLoan?.findMany ||
    prisma.outboundLoanRepayment?.findMany ||
    prisma.loanBilateralOffsetRecord?.findMany ||
    prisma.contractLegacyDebtOffset?.findMany ||
    prisma.companyPoolReceipt?.findMany
  );
  if (!hasAnyModel) return [];

  return prisma.$transaction(async (tx) => {
    const roles = await currentFundCompanyRoles(tx, userId);
    const hasFundRole = roles.some(
      (role) =>
        role === "finance_director" ||
        role === "finance_staff" ||
        role === "comprehensive_director"
    );
    const hasLegacyOffsetSubmitRole = roles.some(
      (role) =>
        role === "comprehensive_staff" ||
        role === "contract_director" ||
        role === "contract_staff"
    );
    if (!hasFundRole && !hasLegacyOffsetSubmitRole) {
      return [];
    }

    const isFinanceDirector = roles.includes("finance_director");
    const statusWhere = isFinanceDirector
      ? { OR: [{ status: "pending_review" }, { status: "returned", createdByUserId: userId }] }
      : { status: "returned", createdByUserId: userId };

    const [
      cashReturns,
      advances,
      nonOpIncomes,
      backfills,
      principalRepaymentBackfills,
      bankFees,
      outboundLoanBackfills,
      outboundLoanRepayments,
      loanBilateralOffsets,
      legacyDebtOffsets,
      companyPoolReceipts
    ] = await Promise.all([
      hasFundRole && tx.projectCashReturnRegistration?.findMany
        ? tx.projectCashReturnRegistration.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              attributionScope: true,
              linkedCompanyNameSnapshot: true,
              counterpartyName: true,
              netCashReceivedCents: true,
              receivedOn: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              project: { select: { id: true, name: true } },
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.registeredFundAdvanceReceipt?.findMany
        ? tx.registeredFundAdvanceReceipt.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              amountYuan: true,
              receivedOn: true,
              contributorNameSnapshot: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              account: { select: { kind: true, company: { select: { name: true } } } },
              project: { select: { id: true, name: true } },
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.nonOperatingIncomeRegistration?.findMany
        ? tx.nonOperatingIncomeRegistration.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              amountCents: true,
              receivedOn: true,
              accountNameSnapshot: true,
              projectId: true,
              projectNameSnapshot: true,
              payerName: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.offlinePaidBackfillRecord?.findMany
        ? tx.offlinePaidBackfillRecord.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              paidAmountCents: true,
              paidOn: true,
              accountNameSnapshot: true,
              payeeName: true,
              projectId: true,
              projectNameSnapshot: true,
              summary: true,
              createdByUserId: true,
              createdByNameSnapshot: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.principalRepaymentBackfillRecord?.findMany
        ? tx.principalRepaymentBackfillRecord.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              contributorNameSnapshot: true,
              amountYuan: true,
              paidOn: true,
              paymentChannel: true,
              accountNameSnapshot: true,
              externalChannelLabel: true,
              thirdPartyPayeeEnabled: true,
              actualPayeeName: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.bankFeeRegistration?.findMany
        ? tx.bankFeeRegistration.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              feeCategory: true,
              accountNameSnapshot: true,
              amountCents: true,
              occurredOn: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.outboundLoan?.findMany
        ? tx.outboundLoan.findMany({
            where: {
              entryMode: "backfill",
              ...statusWhere
            },
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              borrowerNameSnapshot: true,
              amountYuan: true,
              disbursedOn: true,
              fundingChannel: true,
              accountNameSnapshot: true,
              externalChannelLabel: true,
              projectId: true,
              projectNameSnapshot: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.outboundLoanRepayment?.findMany
        ? tx.outboundLoanRepayment.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              borrowerNameSnapshot: true,
              amountYuan: true,
              receivedOn: true,
              receiptChannel: true,
              accountNameSnapshot: true,
              externalChannelLabel: true,
              thirdPartyPayerEnabled: true,
              actualPayerName: true,
              projectId: true,
              projectNameSnapshot: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.loanBilateralOffsetRecord?.findMany
        ? tx.loanBilateralOffsetRecord.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              counterpartyNameSnapshot: true,
              amountYuan: true,
              offsetOn: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      tx.contractLegacyDebtOffset?.findMany
        ? tx.contractLegacyDebtOffset.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              linkedCompanyNameSnapshot: true,
              supplierName: true,
              legacyProjectName: true,
              amountCents: true,
              occurredOn: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              project: { select: { id: true, name: true } },
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([]),
      hasFundRole && tx.companyPoolReceipt?.findMany
        ? tx.companyPoolReceipt.findMany({
            where: statusWhere,
            orderBy: [{ updatedAt: "desc" }],
            take: 100,
            select: {
              id: true,
              code: true,
              status: true,
              revision: true,
              accountNameSnapshot: true,
              sourceLabel: true,
              payerName: true,
              amountCents: true,
              receivedOn: true,
              createdByUserId: true,
              createdAt: true,
              returnedAt: true,
              updatedAt: true,
              createdBy: { select: { name: true } }
            }
          })
        : Promise.resolve([])
    ]);

    const items: WorkItem[] = [];

    for (const row of cashReturns) {
      const isPending = row.status === "pending_review";
      const isPoolScope = row.attributionScope === "company_pool" || !row.project;
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `project-cash-return:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "project_cash_return",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${isPoolScope ? "多项目混池现金回流" : "项目现金回流"}待复核（${row.code}）`
          : `${isPoolScope ? "多项目混池现金回流" : "项目现金回流"}已退回待修改（${row.code}）`,
        payerName: row.counterpartyName?.trim() || null,
        payeeName: row.linkedCompanyNameSnapshot?.trim() || null,
        projectName: row.project?.name ?? "多项目混池（公司统筹）",
        projectId: row.project?.id,
        amountText: `¥${formatMoneyCentsAsYuan(row.netCashReceivedCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/项目现金回流/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of legacyDebtOffsets) {
      const isPending = row.status === "pending_review";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `contract-legacy-debt-offset:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "contract_legacy_debt_offset",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `老项目旧欠抵扣核销待复核（${row.code} · ${row.legacyProjectName}）`
          : `老项目旧欠抵扣核销已退回待修改（${row.code}）`,
        payerName: row.linkedCompanyNameSnapshot?.trim() || null,
        payeeName: row.supplierName?.trim() || null,
        projectName: row.project?.name ?? row.legacyProjectName,
        projectId: row.project?.id,
        amountText: `¥${formatMoneyCentsAsYuan(row.amountCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/合同管理/老项目旧欠抵扣/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of companyPoolReceipts) {
      const isPending = row.status === "pending_review";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `company-pool-receipt:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "company_pool_receipt",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${row.accountNameSnapshot}统筹资金入账待复核（${row.code}）`
          : `${row.accountNameSnapshot}统筹资金入账已退回待修改（${row.code}）`,
        payerName: row.payerName?.trim() || null,
        payeeName: row.accountNameSnapshot?.trim() || null,
        projectName: `公司统筹 · ${row.sourceLabel}`,
        amountText: `¥${formatMoneyCentsAsYuan(row.amountCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/统筹资金入账/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of advances) {
      const isPending = row.status === "pending_review";
      const accountName =
        row.account?.kind === "public_cash"
          ? "公共现金"
          : (row.account?.company?.name ?? "公司资金账户");
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `fund-advance-receipt:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "fund_advance_receipt",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${accountName}垫资/借款待复核（${row.code}）`
          : `${accountName}垫资/借款已退回待修改（${row.code}）`,
        payerName: row.contributorNameSnapshot?.trim() || null,
        payeeName: accountName,
        projectName: row.project?.name ?? accountName,
        projectId: row.project?.id,
        amountText: formatDecimalAmountText(row.amountYuan),
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/垫资借款/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of nonOpIncomes) {
      const isPending = row.status === "pending_review";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `non-operating-income:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "non_operating_income",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${row.accountNameSnapshot}营业外收入待复核（${row.code}）`
          : `${row.accountNameSnapshot}营业外收入已退回待修改（${row.code}）`,
        payerName: row.payerName?.trim() || null,
        payeeName: row.accountNameSnapshot?.trim() || null,
        projectName: row.projectNameSnapshot ?? "公司日常",
        ...(row.projectId ? { projectId: row.projectId } : {}),
        amountText: `¥${formatMoneyCentsAsYuan(row.amountCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/营业外收入/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of backfills) {
      const isPending = row.status === "pending_review";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `offline-paid-backfill:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "offline_paid_backfill",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${row.accountNameSnapshot}线下已付补录待复核（${row.code}）`
          : `${row.accountNameSnapshot}线下已付补录已退回待修改（${row.code}）`,
        payerName: row.accountNameSnapshot?.trim() || null,
        payeeName: row.payeeName?.trim() || null,
        projectName: row.projectNameSnapshot ?? "公司日常",
        ...(row.projectId ? { projectId: row.projectId } : {}),
        amountText: `¥${formatMoneyCentsAsYuan(row.paidAmountCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改并重新提交",
        targetPath: `/线下已付补录/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdByNameSnapshot,
        canHandle: true
      });
    }

    for (const row of principalRepaymentBackfills) {
      const isPending = row.status === "pending_review";
      const channelLabel =
        row.accountNameSnapshot?.trim() ||
        (row.paymentChannel === "external_channel"
          ? (row.externalChannelLabel?.trim() || "非系统外部渠道")
          : "资金账户");
      const contributor = row.contributorNameSnapshot?.trim() || "原出资方";
      const thirdPartyLabel =
        row.thirdPartyPayeeEnabled && row.actualPayeeName?.trim()
          ? `（实际收款方：${row.actualPayeeName.trim()}）`
          : "";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `principal-repayment-backfill:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "principal_repayment_backfill",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${channelLabel}已归还本金补录待复核（${row.code}）`
          : `${channelLabel}已归还本金补录已退回待修改（${row.code}）`,
        payerName: channelLabel,
        payeeName: row.thirdPartyPayeeEnabled && row.actualPayeeName?.trim()
          ? row.actualPayeeName.trim()
          : (row.contributorNameSnapshot?.trim() || null),
        projectName: `冲抵出资方：${contributor}${thirdPartyLabel}`,
        amountText: formatDecimalAmountText(row.amountYuan),
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/已归还本金补录/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of bankFees) {
      const isPending = row.status === "pending_review";
      const accountName = row.accountNameSnapshot?.trim() || "公司对公账户";
      const categoryLabel = bankFeeCategoryLabel(row.feeCategory);
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `bank-fee:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "bank_fee_registration",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${accountName}${categoryLabel}待复核（${row.code}）`
          : `${accountName}${categoryLabel}已退回待修改（${row.code}）`,
        payerName: accountName,
        projectName: BANK_FEE_COST_ATTRIBUTION_LABEL,
        amountText: `¥${formatMoneyCentsAsYuan(row.amountCents)}`,
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/资金账户/银行扣费/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of outboundLoanBackfills) {
      const isPending = row.status === "pending_review";
      const channelLabel =
        row.accountNameSnapshot?.trim() ||
        (row.fundingChannel === "external_channel"
          ? (row.externalChannelLabel?.trim() || "非系统外部渠道")
          : "资金账户");
      const borrower = row.borrowerNameSnapshot?.trim() || "借款人";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `outbound-loan-backfill:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "outbound_loan_backfill",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${channelLabel}补录已出借待复核（${row.code}）`
          : `${channelLabel}补录已出借已退回待修改（${row.code}）`,
        payerName: channelLabel,
        payeeName: borrower,
        projectName: row.projectNameSnapshot?.trim()
          ? `${row.projectNameSnapshot.trim()} · 借款人：${borrower}`
          : `借款人：${borrower}（公司层面出借）`,
        ...(row.projectId ? { projectId: row.projectId } : {}),
        amountText: formatDecimalAmountText(row.amountYuan),
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/借款总台账/补录已出借/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of outboundLoanRepayments) {
      const isPending = row.status === "pending_review";
      const channelLabel =
        row.accountNameSnapshot?.trim() ||
        (row.receiptChannel === "external_channel"
          ? (row.externalChannelLabel?.trim() || "非系统外部渠道")
          : "资金账户");
      const borrower = row.borrowerNameSnapshot?.trim() || "借款人";
      const thirdPartyLabel =
        row.thirdPartyPayerEnabled && row.actualPayerName?.trim()
          ? `（实际付款方：${row.actualPayerName.trim()}（第三方代还））`
          : "";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `outbound-loan-repayment:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "outbound_loan_repayment",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${channelLabel}收回出借本金待复核（${row.code}）`
          : `${channelLabel}收回出借本金已退回待修改（${row.code}）`,
        payerName: row.thirdPartyPayerEnabled && row.actualPayerName?.trim()
          ? row.actualPayerName.trim()
          : borrower,
        payeeName: channelLabel,
        projectName: `借款人：${borrower}${thirdPartyLabel}`,
        ...(row.projectId ? { projectId: row.projectId } : {}),
        amountText: formatDecimalAmountText(row.amountYuan),
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/借款总台账/收回本金/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    for (const row of loanBilateralOffsets) {
      const isPending = row.status === "pending_review";
      const counterparty = row.counterpartyNameSnapshot?.trim() || "往来对象";
      items.push({
        [workItemNoticeAt]: (isPending ? row.updatedAt : row.returnedAt) ?? row.createdAt,
        id: `loan-bilateral-offset:${row.id}:${row.status}:${row.revision}`,
        type: isPending ? "approval" : "draft",
        actionGroup: isPending ? "review" : "supplement",
        businessType: "loan_bilateral_offset",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPending
          ? `${counterparty} · 双向显式互抵待复核（${row.code}）`
          : `${counterparty} · 双向显式互抵已退回待修改（${row.code}）`,
        payeeName: counterparty,
        projectName: `往来对象：${counterparty}`,
        amountText: formatDecimalAmountText(row.amountYuan),
        currentNode: isPending ? "财务主管复核" : "已退回待修改",
        stayedText: "",
        nextAction: isPending ? "复核确认或退回" : "修改重提或作废放弃",
        targetPath: `/借款总台账/双向互抵/${encodeURIComponent(row.id)}`,
        tone: isPending ? "warning" : "danger",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    return items;
  });
}

/**
 * 审批型对外出借「已批待放款 / 部分放款」实付待办投影（全站实付收口第 7 类硬边界）：
 * - preferredFundingChannel = 'company'：仅推 finance_staff（出纳），不推 finance_director/finance_accountant/高管；
 * - preferredFundingChannel = 'public_cash'：仅推当前在任公共现金保管人 comprehensive_director。
 */
export async function outboundLoanDisbursementWorkItems(
  prisma: PrismaService,
  userId: string
): Promise<WorkItem[]> {
  if (!prisma || typeof prisma.$transaction !== "function" || !prisma.outboundLoan?.findMany) {
    return [];
  }

  return prisma.$transaction(async (tx) => {
    const roles = await currentFundCompanyRoles(tx, userId);
    const isFinanceStaff = roles.includes("finance_staff");
    const hasComprehensiveDirector = roles.includes("comprehensive_director");

    let isPublicCashCustodian = false;
    if (hasComprehensiveDirector && typeof tx.registeredFundAccount?.findUnique === "function") {
      const cashAccount = await tx.registeredFundAccount.findUnique({
        where: { scopeKey: "public_cash" },
        select: { publicCashCustody: { select: { currentCustodianId: true } } }
      });
      isPublicCashCustodian = cashAccount?.publicCashCustody?.currentCustodianId === userId;
    }

    const allowedChannels: Array<"company" | "public_cash"> = [];
    if (isFinanceStaff) allowedChannels.push("company");
    if (isPublicCashCustodian) allowedChannels.push("public_cash");
    if (!allowedChannels.length) return [];

    const rows = await tx.outboundLoan.findMany({
      where: {
        entryMode: "approval",
        status: { in: ["approved_pending_disbursement", "partially_disbursed"] },
        preferredFundingChannel: { in: allowedChannels }
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 100,
      select: {
        id: true,
        code: true,
        status: true,
        revision: true,
        borrowerNameSnapshot: true,
        accountNameSnapshot: true,
        projectId: true,
        projectNameSnapshot: true,
        amountYuan: true,
        disbursedYuan: true,
        preferredFundingChannel: true,
        approvedAt: true,
        createdAt: true,
        updatedAt: true,
        createdBy: { select: { name: true } }
      }
    });

    const items: WorkItem[] = [];
    for (const row of rows) {
      const remainingYuan = new Prisma.Decimal(String(row.amountYuan)).minus(
        new Prisma.Decimal(String(row.disbursedYuan ?? 0))
      );
      if (remainingYuan.lte(0)) continue;
      const isPublicCash = row.preferredFundingChannel === "public_cash";
      const borrower = row.borrowerNameSnapshot?.trim() || "借款人";
      items.push({
        [workItemNoticeAt]: row.approvedAt ?? row.updatedAt ?? row.createdAt,
        id: `outbound-loan-disbursement:${row.id}:${row.status}:${row.revision}`,
        type: "payment_execution",
        actionGroup: "payment",
        businessType: "outbound_loan",
        businessId: row.id,
        businessCode: row.code,
        businessStatus: row.status,
        title: isPublicCash
          ? `${borrower} · 对外出借待公共现金放款（${row.code}）`
          : `${borrower} · 对外出借待出纳放款（${row.code}）`,
        payerName: isPublicCash ? "公共现金" : (row.accountNameSnapshot?.trim() || null),
        payeeName: borrower,
        projectName: row.projectNameSnapshot?.trim() || "公司层面出借",
        ...(row.projectId ? { projectId: row.projectId } : {}),
        amountText: `待放款 ${formatDecimalAmountText(remainingYuan)}`,
        currentNode: isPublicCash ? "公共现金放款登记" : "对公户放款登记",
        stayedText: "",
        nextAction: "登记放款实付",
        targetPath: `/借款总台账/对外出借/${encodeURIComponent(row.id)}`,
        tone: "warning",
        applicantName: row.createdBy?.name,
        canHandle: true
      });
    }

    return items;
  });
}
