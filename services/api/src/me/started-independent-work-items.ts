import type { PrismaService } from "../database/prisma.service";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan } from "../money/decimal-money";
import type { SpotProcurementPilotService } from "../spot-procurement/spot-procurement-pilot.service";
import { formatStayedDuration } from "./independent-pending-work-items";
import type { WorkItem } from "./me.service";
import { workItemNoticeAt } from "./work-item-notice-order";

export interface StartedAdditionalIndependentInput {
  prisma: PrismaService;
  userId: string;
  projectNameById: ReadonlyMap<string, string>;
  evaluatedAt: Date;
  spotPilot?: SpotProcurementPilotService;
}

function hasFindMany(prisma: PrismaService, modelName: string): boolean {
  const delegate = (prisma as unknown as Record<string, { findMany?: unknown }>)[modelName];
  return typeof delegate?.findMany === "function";
}

function cleanText(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function formatCents(cents: bigint | null | undefined, emptyText = "详见业务详情"): string {
  if (cents === null || cents === undefined) return emptyText;
  return `¥${formatMoneyCentsAsYuan(dbMoneyToBigInt(cents, "金额"))}`;
}

function formatDecimalYuan(
  value: { toFixed?: (digits?: number) => string } | string | number | null | undefined,
  emptyText = "详见业务详情"
): string {
  if (value === null || value === undefined) return emptyText;
  const raw =
    typeof value === "object" && typeof value.toFixed === "function"
      ? value.toFixed(4)
      : String(value);
  const trimmed = raw.replace(/(\.\d*?[1-9])0+$/u, "$1").replace(/\.0+$/u, ".00");
  return `¥${trimmed}`;
}

function resolveContractPartyA(
  contract: { companyEntityName?: string | null },
  version?: { signingSubjectType?: string | null; affiliateNameSnapshot?: string | null; companyEntityNameSnapshot?: string | null }
): string | null {
  if (version?.signingSubjectType === "affiliate" || version?.signingSubjectType === "upward") {
    return (
      cleanText(version.affiliateNameSnapshot) ??
      cleanText(contract.companyEntityName) ??
      cleanText(version.companyEntityNameSnapshot)
    );
  }
  return cleanText(contract.companyEntityName) ?? cleanText(version?.companyEntityNameSnapshot);
}

/**
 * 补齐「我发起的（startedByMe）」中此前遗漏的进行中独立复核与归档流程：
 * - 11 类资金账户历史收款/补录/互抵/统筹复核（fundHistoricalReceiptWorkItems）
 * - 5 类合同台账与银行核验复核（contractHandlingWorkItems）
 * - 资金账户转款确认（RegisteredFundTransfer）
 * - 合同用章（contract_seal）、合同归档（contract_archive）、结算归档（settlement_archive）
 * - 代付原债更正确认（company_transfer_original_debt_correction）
 * - 零采收货复核、员工还款确认、无票/票据例外确认、合同/条款/结算模板发布审核
 *
 * 所有查询均在内存侧复核 `status` 与 `userId`，确保局部 mock 环境下不产生误报；
 * 独立复核不可通过 `POST /approval-progress/independent:...` 统一撤回，因此 `canWithdraw` 明确为 `false`。
 */
export async function startedAdditionalIndependentWorkItems(
  input: StartedAdditionalIndependentInput
): Promise<WorkItem[]> {
  const { prisma, userId, projectNameById, evaluatedAt, spotPilot } = input;
  const items: WorkItem[] = [];
  const projectName = (projectId: string | null | undefined, fallback = "公司日常") =>
    projectId ? (projectNameById.get(projectId) ?? "所属项目") : fallback;

  const pushStarted = (
    draft: Omit<WorkItem, "stayedText" | "canHandle" | "tone" | "canWithdraw"> & {
      stayedAt: Date;
    }
  ) => {
    const { stayedAt, ...rest } = draft;
    items.push({
      ...rest,
      submittedAt: rest.submittedAt ?? stayedAt.toISOString(),
      [workItemNoticeAt]: stayedAt,
      stayedText: formatStayedDuration(stayedAt, evaluatedAt),
      tone: "primary",
      canHandle: false,
      canWithdraw: false
    });
  };

  const collectors: Array<() => Promise<void>> = [
    // 1. 11 类资金历史收款/补录/对外出借补录与收回/互抵/统筹复核 (status = "pending_review")
    async () => {
      if (hasFindMany(prisma, "projectCashReturnRegistration")) {
        const rows = await prisma.projectCashReturnRegistration.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            counterpartyName: true,
            linkedCompanyNameSnapshot: true,
            netCashReceivedCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:project_cash_return:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "project_cash_return",
            progressBusinessType: "project_cash_return",
            progressBusinessId: row.id,
            progressInstanceId: `independent:project_cash_return:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "项目现金回流",
            businessStatus: row.status,
            title: `项目现金回流复核：${row.counterpartyName || row.code}`,
            payerName: cleanText(row.counterpartyName),
            payeeName: cleanText(row.linkedCompanyNameSnapshot),
            projectId: row.projectId ?? undefined,
            projectName: projectName(row.projectId, "公司资金账户"),
            amountText: formatCents(row.netCashReceivedCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "registeredFundAdvanceReceipt")) {
        const rows = await prisma.registeredFundAdvanceReceipt.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            contributorNameSnapshot: true,
            amountYuan: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:fund_advance_receipt:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "fund_advance_receipt",
            progressBusinessType: "fund_advance_receipt",
            progressBusinessId: row.id,
            progressInstanceId: `independent:fund_advance_receipt:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "垫资/借款收款",
            businessStatus: row.status,
            title: `垫资/借款收款复核：${row.contributorNameSnapshot || row.code}`,
            payerName: cleanText(row.contributorNameSnapshot),
            projectId: row.projectId ?? undefined,
            projectName: projectName(row.projectId, "公司资金账户"),
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "nonOperatingIncomeRegistration")) {
        const rows = await prisma.nonOperatingIncomeRegistration.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            projectNameSnapshot: true,
            payerName: true,
            accountNameSnapshot: true,
            amountCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:non_operating_income:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "non_operating_income",
            progressBusinessType: "non_operating_income",
            progressBusinessId: row.id,
            progressInstanceId: `independent:non_operating_income:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "营业外收入",
            businessStatus: row.status,
            title: `营业外收入复核：${row.payerName || row.code}`,
            payerName: cleanText(row.payerName),
            payeeName: cleanText(row.accountNameSnapshot),
            projectId: row.projectId ?? undefined,
            projectName: row.projectId ? (projectNameById.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目") : "公司资金账户",
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "offlinePaidBackfillRecord")) {
        const rows = await prisma.offlinePaidBackfillRecord.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            projectNameSnapshot: true,
            accountNameSnapshot: true,
            payeeName: true,
            summary: true,
            paidAmountCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:offline_paid_backfill:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "offline_paid_backfill",
            progressBusinessType: "offline_paid_backfill",
            progressBusinessId: row.id,
            progressInstanceId: `independent:offline_paid_backfill:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "线下已付补录",
            businessStatus: row.status,
            title: `线下已付补录复核：${row.summary || row.payeeName || row.code}`,
            summary: cleanText(row.summary) ?? row.code,
            payerName: cleanText(row.accountNameSnapshot),
            payeeName: cleanText(row.payeeName),
            projectId: row.projectId ?? undefined,
            projectName: row.projectId ? (projectNameById.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目") : "公司日常",
            amountText: formatCents(row.paidAmountCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "principalRepaymentBackfillRecord")) {
        const rows = await prisma.principalRepaymentBackfillRecord.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            contributorNameSnapshot: true,
            accountNameSnapshot: true,
            amountYuan: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:principal_repayment_backfill:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "principal_repayment_backfill",
            progressBusinessType: "principal_repayment_backfill",
            progressBusinessId: row.id,
            progressInstanceId: `independent:principal_repayment_backfill:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "已归还本金补录",
            businessStatus: row.status,
            title: `已归还本金补录复核：${row.contributorNameSnapshot || row.code}`,
            payerName: cleanText(row.accountNameSnapshot),
            payeeName: cleanText(row.contributorNameSnapshot),
            projectName: "公司资金账户",
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "bankFeeRegistration")) {
        const rows = await prisma.bankFeeRegistration.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            accountNameSnapshot: true,
            amountCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:bank_fee_registration:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "bank_fee_registration",
            progressBusinessType: "bank_fee_registration",
            progressBusinessId: row.id,
            progressInstanceId: `independent:bank_fee_registration:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "公司银行扣费",
            businessStatus: row.status,
            title: `公司银行扣费复核：${row.accountNameSnapshot || row.code}`,
            payerName: cleanText(row.accountNameSnapshot),
            payeeName: "开户银行",
            projectName: "公司资金账户",
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "outboundLoan")) {
        const rows = await prisma.outboundLoan.findMany({
          where: { entryMode: "backfill", status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            entryMode: true,
            status: true,
            projectId: true,
            projectNameSnapshot: true,
            borrowerNameSnapshot: true,
            accountNameSnapshot: true,
            amountYuan: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.entryMode !== "backfill" || row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:outbound_loan_backfill:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "outbound_loan_backfill",
            progressBusinessType: "outbound_loan_backfill",
            progressBusinessId: row.id,
            progressInstanceId: `independent:outbound_loan_backfill:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "对外出借补录",
            businessStatus: row.status,
            title: `对外出借补录复核：${row.borrowerNameSnapshot || row.code}`,
            payerName: cleanText(row.accountNameSnapshot),
            payeeName: cleanText(row.borrowerNameSnapshot),
            projectId: row.projectId ?? undefined,
            projectName: row.projectId ? (projectNameById.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目") : "公司层面出借",
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: `/借款总台账/对外出借/${encodeURIComponent(row.id)}`,
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "outboundLoanRepayment")) {
        const rows = await prisma.outboundLoanRepayment.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            projectNameSnapshot: true,
            borrowerNameSnapshot: true,
            accountNameSnapshot: true,
            amountYuan: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:outbound_loan_repayment:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "outbound_loan_repayment",
            progressBusinessType: "outbound_loan_repayment",
            progressBusinessId: row.id,
            progressInstanceId: `independent:outbound_loan_repayment:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "对外出借收回",
            businessStatus: row.status,
            title: `对外出借收回本金复核：${row.borrowerNameSnapshot || row.code}`,
            payerName: cleanText(row.borrowerNameSnapshot),
            payeeName: cleanText(row.accountNameSnapshot),
            projectId: row.projectId ?? undefined,
            projectName: row.projectId ? (projectNameById.get(row.projectId) ?? row.projectNameSnapshot ?? "所属项目") : "公司层面出借",
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/借款总台账",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "loanBilateralOffsetRecord")) {
        const rows = await prisma.loanBilateralOffsetRecord.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            counterpartyNameSnapshot: true,
            amountYuan: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:loan_bilateral_offset:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "loan_bilateral_offset",
            progressBusinessType: "loan_bilateral_offset",
            progressBusinessId: row.id,
            progressInstanceId: `independent:loan_bilateral_offset:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "双向显式互抵",
            businessStatus: row.status,
            title: `双向显式互抵复核：${row.counterpartyNameSnapshot || row.code}`,
            payeeName: cleanText(row.counterpartyNameSnapshot),
            projectName: "公司资金账户",
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/借款总台账",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "contractLegacyDebtOffset")) {
        const rows = await prisma.contractLegacyDebtOffset.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            projectId: true,
            linkedCompanyNameSnapshot: true,
            supplierName: true,
            amountCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:contract_legacy_debt_offset:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_legacy_debt_offset",
            progressBusinessType: "contract_legacy_debt_offset",
            progressBusinessId: row.id,
            progressInstanceId: `independent:contract_legacy_debt_offset:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "老项目旧欠抵扣",
            businessStatus: row.status,
            title: `老项目旧欠抵扣复核：${row.supplierName || row.code}`,
            payerName: cleanText(row.linkedCompanyNameSnapshot),
            payeeName: cleanText(row.supplierName),
            projectId: row.projectId ?? undefined,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "companyPoolReceipt")) {
        const rows = await prisma.companyPoolReceipt.findMany({
          where: { status: "pending_review", createdByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 100,
          select: {
            id: true,
            code: true,
            status: true,
            payerName: true,
            accountNameSnapshot: true,
            amountCents: true,
            createdByUserId: true,
            createdAt: true,
            updatedAt: true
          }
        });
        for (const row of rows) {
          if (row.status !== "pending_review" || row.createdByUserId !== userId) continue;
          pushStarted({
            id: `started:company_pool_receipt:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "company_pool_receipt",
            progressBusinessType: "company_pool_receipt",
            progressBusinessId: row.id,
            progressInstanceId: `independent:company_pool_receipt:${row.id}`,
            businessId: row.id,
            businessCode: row.code || "公司统筹入账",
            businessStatus: row.status,
            title: `公司统筹入账复核：${row.payerName || row.code}`,
            payerName: cleanText(row.payerName),
            payeeName: cleanText(row.accountNameSnapshot),
            projectName: "公司资金账户",
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管复核",
            nextAction: "等待财务主管复核",
            targetPath: "/资金账户",
            stayedAt: row.updatedAt ?? row.createdAt
          });
        }
      }
    },

    // 2. 5 类合同台账/银行流水复核 (contractHandlingWorkItems)
    async () => {
      if (hasFindMany(prisma, "contractEconomicReview")) {
        const rows = await prisma.contractEconomicReview.findMany({
          where: { status: { in: ["pending_review", "pending_finance"] }, preparedByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, projectId: true, status: true, reason: true, preparedByUserId: true, createdAt: true }
        });
        for (const row of rows) {
          if (!["pending_review", "pending_finance"].includes(row.status) || row.preparedByUserId !== userId) continue;
          pushStarted({
            id: `started:contract_economic_review:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_economic_review",
            progressBusinessType: "contract_economic_review",
            progressBusinessId: row.id,
            progressInstanceId: `independent:contract_economic_review:${row.id}`,
            businessId: row.id,
            businessCode: "履约范围复核",
            businessStatus: row.status,
            title: row.status === "pending_finance" ? "履约重复财务复核" : "履约范围合同复核",
            summary: cleanText(row.reason) ?? "履约范围复核",
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: "详见复核依据",
            currentNode: row.status === "pending_finance" ? "待财务主管复核" : "待合同主管复核",
            nextAction: "查看复核进度",
            targetPath: `/合同工作台?projectId=${encodeURIComponent(row.projectId)}&ledgerSection=contracts`,
            stayedAt: row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "upwardContractAmountRevision")) {
        const rows = await prisma.upwardContractAmountRevision.findMany({
          where: { status: "pending_confirm", recordedByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, projectId: true, status: true, reason: true, amountCents: true, recordedByUserId: true, createdAt: true }
        });
        for (const row of rows) {
          if (row.status !== "pending_confirm" || row.recordedByUserId !== userId) continue;
          pushStarted({
            id: `started:upward_contract_amount_revision:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "upward_contract_amount_revision",
            progressBusinessType: "upward_contract_amount_revision",
            progressBusinessId: row.id,
            progressInstanceId: `independent:upward_contract_amount_revision:${row.id}`,
            businessId: row.id,
            businessCode: "对上合同金额修订",
            businessStatus: row.status,
            title: "对上合同金额修订确认",
            summary: cleanText(row.reason) ?? "对上合同金额修订",
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "待合同主管确认",
            nextAction: "查看复核进度",
            targetPath: `/合同工作台?projectId=${encodeURIComponent(row.projectId)}&ledgerSection=contracts`,
            stayedAt: row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "contractBankVerificationRequest")) {
        const rows = await prisma.contractBankVerificationRequest.findMany({
          where: { status: "pending_confirm", recordedByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, projectId: true, status: true, companyName: true, reason: true, amountCents: true, recordedByUserId: true, createdAt: true }
        });
        for (const row of rows) {
          if (row.status !== "pending_confirm" || row.recordedByUserId !== userId) continue;
          pushStarted({
            id: `started:contract_bank_verification:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_bank_verification",
            progressBusinessType: "contract_bank_verification",
            progressBusinessId: row.id,
            progressInstanceId: `independent:contract_bank_verification:${row.id}`,
            businessId: row.id,
            businessCode: "银行流水核验",
            businessStatus: row.status,
            title: `银行流水核验：${row.companyName || row.reason || "账户核验"}`,
            summary: cleanText(row.reason) ?? cleanText(row.companyName),
            payerName: cleanText(row.companyName),
            projectId: row.projectId ?? undefined,
            projectName: projectName(row.projectId, "公司自有资金"),
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管核验",
            nextAction: "查看核验进度",
            targetPath: row.projectId
              ? `/合同工作台?projectId=${encodeURIComponent(row.projectId)}&ledgerSection=payments`
              : "/公司互转台账",
            stayedAt: row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "contractProxyExecution")) {
        const rows = await prisma.contractProxyExecution.findMany({
          where: { status: "pending_confirm", recordedByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, projectId: true, status: true, reason: true, amountCents: true, recordedByUserId: true, createdAt: true }
        });
        for (const row of rows) {
          if (row.status !== "pending_confirm" || row.recordedByUserId !== userId) continue;
          pushStarted({
            id: `started:contract_proxy_execution:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "contract_proxy_execution",
            progressBusinessType: "contract_proxy_execution",
            progressBusinessId: row.id,
            progressInstanceId: `independent:contract_proxy_execution:${row.id}`,
            businessId: row.id,
            businessCode: "代付及往来确认",
            businessStatus: row.status,
            title: "代付及往来确认",
            summary: cleanText(row.reason) ?? "代付及往来确认",
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管确认",
            nextAction: "查看复核进度",
            targetPath: `/合同工作台?projectId=${encodeURIComponent(row.projectId)}&ledgerSection=payments`,
            stayedAt: row.createdAt
          });
        }
      }
    },
    async () => {
      if (hasFindMany(prisma, "upwardReceiptMatch")) {
        const rows = await prisma.upwardReceiptMatch.findMany({
          where: { status: "pending_confirm", recordedByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: { id: true, projectId: true, status: true, reason: true, amountCents: true, recordedByUserId: true, createdAt: true }
        });
        for (const row of rows) {
          if (row.status !== "pending_confirm" || row.recordedByUserId !== userId) continue;
          pushStarted({
            id: `started:upward_receipt_match:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "upward_receipt_match",
            progressBusinessType: "upward_receipt_match",
            progressBusinessId: row.id,
            progressInstanceId: `independent:upward_receipt_match:${row.id}`,
            businessId: row.id,
            businessCode: "对上到账核销",
            businessStatus: row.status,
            title: "对上到账核销确认",
            summary: cleanText(row.reason) ?? "对上到账核销",
            projectId: row.projectId,
            projectName: projectName(row.projectId),
            amountText: formatCents(row.amountCents),
            currentNode: "待财务主管确认",
            nextAction: "查看复核进度",
            targetPath: `/合同工作台?projectId=${encodeURIComponent(row.projectId)}&ledgerSection=receipts`,
            stayedAt: row.createdAt
          });
        }
      }
    },

    // 3. 资金账户转款确认 (RegisteredFundTransfer)
    async () => {
      if (hasFindMany(prisma, "registeredFundTransfer")) {
        const rows = await prisma.registeredFundTransfer.findMany({
          where: { status: { in: ["pending_receipt", "rejected_held"] }, createdByUserId: userId },
          orderBy: { createdAt: "desc" },
          take: 100,
          select: {
            id: true,
            status: true,
            amountYuan: true,
            evidenceReference: true,
            createdByUserId: true,
            createdAt: true,
            sourceAccount: { select: { kind: true, company: { select: { name: true } } } },
            destinationAccount: { select: { kind: true, company: { select: { name: true } } } }
          }
        });
        for (const row of rows) {
          if (!["pending_receipt", "rejected_held"].includes(row.status) || row.createdByUserId !== userId) continue;
          const payerName = row.sourceAccount?.kind === "public_cash" ? "公共现金" : cleanText(row.sourceAccount?.company?.name);
          const payeeName = row.destinationAccount?.kind === "public_cash" ? "公共现金" : cleanText(row.destinationAccount?.company?.name);
          pushStarted({
            id: `started:registered_fund_transfer:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: "registered_fund_transfer",
            progressBusinessType: "registered_fund_transfer",
            progressBusinessId: row.id,
            progressInstanceId: `independent:registered_fund_transfer:${row.id}`,
            businessId: row.id,
            businessCode: row.evidenceReference || "资金账户转款",
            businessStatus: row.status,
            title: "资金账户转款确认",
            payerName,
            payeeName,
            projectName: payerName ?? payeeName ?? "资金账户",
            amountText: formatDecimalYuan(row.amountYuan),
            currentNode: row.status === "rejected_held" ? "转款被驳回待处理" : "待收款方确认实收",
            nextAction: "查看转款确认进度",
            targetPath: "/资金账户",
            stayedAt: row.createdAt
          });
        }
      }
    },

    // 4 & 5. 合同用章（contract_seal）与合同归档（contract_archive）
    async () => {
      if (!hasFindMany(prisma, "contractVersion") || !hasFindMany(prisma, "contract")) return;
      const sealAndArchiveStatuses = [
        "approved_pending_seal",
        "seal_approved_pending_archive",
        "pending_archive_confirm"
      ];
      const [ownedContracts, sealTasks, archiveFiles, formalFiles, v2Reviews] = await Promise.all([
        prisma.contract.findMany({
          where: { ownerUserId: userId, voidedAt: null },
          select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true, ownerUserId: true, voidedAt: true }
        }),
        hasFindMany(prisma, "contractSealTask")
          ? prisma.contractSealTask.findMany({
              where: { handlerUserId: userId, status: { not: "cancelled" } },
              select: { contractVersionId: true, handlerUserId: true, status: true }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "contractArchiveFile")
          ? prisma.contractArchiveFile.findMany({
              where: { uploadedByUserId: userId, status: "pending_confirm" },
              select: { contractVersionId: true, uploadedByUserId: true, status: true }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "contractFormalFile")
          ? prisma.contractFormalFile.findMany({
              where: { uploadedByUserId: userId, purpose: "mutually_signed_final", status: "active" },
              select: { contractVersionId: true, uploadedByUserId: true, purpose: true, status: true }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "contractV2ArchiveReview")
          ? prisma.contractV2ArchiveReview.findMany({
              where: { submittedByUserId: userId, status: "pending_confirm" },
              select: { contractVersionId: true, submittedByUserId: true, status: true }
            })
          : Promise.resolve([])
      ]);
      const validOwnedContracts = ownedContracts.filter(
        (c) => c.ownerUserId === userId && !c.voidedAt
      );
      const validOwnedContractIds = new Set(validOwnedContracts.map((c) => c.id));
      const initiatedVersionIds = new Set<string>([
        ...sealTasks
          .filter((t) => t.handlerUserId === userId && t.status !== "cancelled")
          .map((t) => t.contractVersionId),
        ...archiveFiles
          .filter((f) => f.uploadedByUserId === userId && f.status === "pending_confirm")
          .map((f) => f.contractVersionId),
        ...formalFiles
          .filter((f) => f.uploadedByUserId === userId && f.purpose === "mutually_signed_final" && f.status === "active")
          .map((f) => f.contractVersionId),
        ...v2Reviews
          .filter((r) => r.submittedByUserId === userId && r.status === "pending_confirm")
          .map((r) => r.contractVersionId)
      ]);
      if (!validOwnedContractIds.size && !initiatedVersionIds.size) return;

      const versions = await prisma.contractVersion.findMany({
        where: {
          status: { in: sealAndArchiveStatuses },
          OR: [
            ...(validOwnedContractIds.size ? [{ contractId: { in: [...validOwnedContractIds] } }] : []),
            ...(initiatedVersionIds.size ? [{ id: { in: [...initiatedVersionIds] } }] : [])
          ]
        },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          contractId: true,
          status: true,
          contractGovernanceVersion: true,
          numericProtocolVersion: true,
          amountCents: true,
          signingSubjectType: true,
          companyEntityNameSnapshot: true,
          affiliateNameSnapshot: true,
          updatedAt: true
        }
      });
      const candidateVersions = versions.filter(
        (v) =>
          sealAndArchiveStatuses.includes(v.status) &&
          (validOwnedContractIds.has(v.contractId) || initiatedVersionIds.has(v.id))
      );
      if (!candidateVersions.length) return;

      // 针对受控合同的 approved_pending_seal，仅当存在未取消的 ContractSealTask 时才存在 independent:contract_seal:* 进度源；
      // 未生成用章任务或任务已取消前不拼接 progressInstanceId，避免「查看进度」404（sources.ts:381）。
      const versionIdsWithActiveSealTask = new Set<string>(
        sealTasks.filter((t) => t.status !== "cancelled").map((t) => t.contractVersionId)
      );
      const uncheckedGovernedSealIds = candidateVersions
        .filter(
          (v) =>
            v.status === "approved_pending_seal" &&
            (v.contractGovernanceVersion === 1 || v.numericProtocolVersion === 2) &&
            !versionIdsWithActiveSealTask.has(v.id)
        )
        .map((v) => v.id);
      if (uncheckedGovernedSealIds.length && hasFindMany(prisma, "contractSealTask")) {
        const extraSealTasks = await prisma.contractSealTask.findMany({
          where: {
            contractVersionId: { in: uncheckedGovernedSealIds },
            status: { not: "cancelled" }
          },
          select: { contractVersionId: true, status: true }
        });
        for (const t of extraSealTasks) {
          if (t.status !== "cancelled") {
            versionIdsWithActiveSealTask.add(t.contractVersionId);
          }
        }
      }

      // 针对 seal_approved_pending_archive，仅当存在已提交归档复核或归档文件时才存在 independent:contract_archive:* 进度源；
      // 未上传/未提交复核前不拼接 progressInstanceId，避免「查看进度」404（sources.ts:421）。
      const sealPendingArchiveIds = candidateVersions
        .filter((v) => v.status === "seal_approved_pending_archive")
        .map((v) => v.id);
      const sealPendingArchiveHasProgress = new Set<string>([
        ...archiveFiles.filter((f) => f.status === "pending_confirm").map((f) => f.contractVersionId),
        ...formalFiles
          .filter((f) => f.purpose === "mutually_signed_final" && f.status === "active")
          .map((f) => f.contractVersionId),
        ...v2Reviews.filter((r) => r.status === "pending_confirm").map((r) => r.contractVersionId)
      ]);
      const uncheckedSealPendingIds = sealPendingArchiveIds.filter((id) => !sealPendingArchiveHasProgress.has(id));
      if (uncheckedSealPendingIds.length) {
        const [extraV2, extraArchive, extraFormal] = await Promise.all([
          hasFindMany(prisma, "contractV2ArchiveReview")
            ? prisma.contractV2ArchiveReview.findMany({
                where: {
                  contractVersionId: { in: uncheckedSealPendingIds },
                  status: { notIn: ["draft", "withdrawn", "abandoned"] }
                },
                select: { contractVersionId: true, status: true }
              })
            : Promise.resolve([]),
          hasFindMany(prisma, "contractArchiveFile")
            ? prisma.contractArchiveFile.findMany({
                where: { contractVersionId: { in: uncheckedSealPendingIds } },
                select: { contractVersionId: true }
              })
            : Promise.resolve([]),
          hasFindMany(prisma, "contractFormalFile")
            ? prisma.contractFormalFile.findMany({
                where: { contractVersionId: { in: uncheckedSealPendingIds }, purpose: "mutually_signed_final" },
                select: { contractVersionId: true }
              })
            : Promise.resolve([])
        ]);
        for (const r of extraV2) {
          if (!["draft", "withdrawn", "abandoned"].includes(r.status)) {
            sealPendingArchiveHasProgress.add(r.contractVersionId);
          }
        }
        for (const f of extraArchive) sealPendingArchiveHasProgress.add(f.contractVersionId);
        for (const f of extraFormal) sealPendingArchiveHasProgress.add(f.contractVersionId);
      }

      const contractById = new Map(validOwnedContracts.map((c) => [c.id, c]));
      const missingContractIds = [
        ...new Set(candidateVersions.map((v) => v.contractId).filter((id) => !contractById.has(id)))
      ];
      if (missingContractIds.length) {
        const extraContracts = await prisma.contract.findMany({
          where: { id: { in: missingContractIds }, voidedAt: null },
          select: { id: true, projectId: true, code: true, temporaryCode: true, name: true, counterparty: true, companyEntityName: true, ownerUserId: true, voidedAt: true }
        });
        for (const c of extraContracts) {
          if (!c.voidedAt) contractById.set(c.id, c);
        }
      }

      const seenVersionIds = new Set<string>();
      for (const version of candidateVersions) {
        if (seenVersionIds.has(version.id)) continue;
        const contract = contractById.get(version.contractId);
        if (!contract || contract.voidedAt) continue;
        seenVersionIds.add(version.id);
        const code = contract.code ?? contract.temporaryCode ?? contract.id;
        const isSeal = version.status === "approved_pending_seal";
        const isGovernedSeal =
          isSeal && (version.contractGovernanceVersion === 1 || version.numericProtocolVersion === 2);
        const hasSealProgressSource =
          isSeal && (!isGovernedSeal || versionIdsWithActiveSealTask.has(version.id));
        const progressKind = isSeal ? "contract_seal" : "contract_archive";
        const hasProgressSource =
          hasSealProgressSource ||
          version.status === "pending_archive_confirm" ||
          sealPendingArchiveHasProgress.has(version.id);
        pushStarted({
          id: `started:${isSeal ? "contract-seal" : "contract-archive"}:${version.id}`,
          type: "archive",
          actionGroup: isSeal ? "approval" : version.status === "pending_archive_confirm" ? "review" : "supplement",
          businessType: "contract_version",
          ...(hasProgressSource
            ? {
                progressBusinessType: progressKind,
                progressBusinessId: version.id,
                progressInstanceId: `independent:${progressKind}:${version.id}`
              }
            : {}),
          businessId: version.id,
          businessCode: code,
          businessStatus: version.status,
          title: contract.name,
          summary: contract.name,
          payerName: resolveContractPartyA(contract, version),
          payeeName: cleanText(contract.counterparty),
          projectId: contract.projectId,
          projectName: projectName(contract.projectId),
          amountText: formatCents(version.amountCents),
          currentNode: isSeal
            ? "待综合部主管同意用章"
            : version.status === "pending_archive_confirm"
              ? "待合同主管确认归档"
              : "已批用章待归档",
          nextAction: isSeal ? "查看用章进度" : "查看合同归档进度",
          targetPath: `/合同管理/${encodeURIComponent(code)}`,
          stayedAt: version.updatedAt
        });
      }
    },

    // 6. 结算归档（settlement_archive）
    async () => {
      if (!hasFindMany(prisma, "settlement")) return;
      const archiveStatuses = [
        "approved_pending_archive",
        "archive_pending",
        "pending_archive_confirm"
      ];
      const settlements = await prisma.settlement.findMany({
        where: { preparedByUserId: userId, status: { in: archiveStatuses } },
        orderBy: { updatedAt: "desc" },
        select: {
          id: true,
          projectId: true,
          contractId: true,
          code: true,
          periodLabel: true,
          status: true,
          amountCents: true,
          preparedByUserId: true,
          updatedAt: true
        }
      });
      const matched = settlements.filter(
        (s) => s.preparedByUserId === userId && archiveStatuses.includes(s.status)
      );
      if (!matched.length) return;
      const contracts = hasFindMany(prisma, "contract")
        ? await prisma.contract.findMany({
            where: { id: { in: [...new Set(matched.map((s) => s.contractId))] } },
            select: { id: true, name: true, counterparty: true, companyEntityName: true }
          })
        : [];
      const contractById = new Map(contracts.map((c) => [c.id, c]));
      for (const s of matched) {
        const contract = contractById.get(s.contractId);
        const isConfirm = s.status === "pending_archive_confirm" || s.status === "archive_pending";
        // sources.ts:456 仅对 pending_archive_confirm | effective | partially_paid | paid 提供 settlement_archive 进度源
        const hasProgressSource = s.status === "pending_archive_confirm";
        pushStarted({
          id: `started:settlement-archive:${s.id}`,
          type: "archive",
          actionGroup: isConfirm ? "review" : "supplement",
          businessType: "settlement",
          ...(hasProgressSource
            ? {
                progressBusinessType: "settlement_archive",
                progressBusinessId: s.id,
                progressInstanceId: `independent:settlement_archive:${s.id}`
              }
            : {}),
          businessId: s.id,
          businessCode: s.code,
          businessStatus: s.status,
          title: contract?.name ?? `结算 ${s.periodLabel}`,
          summary: [cleanText(contract?.name), cleanText(s.periodLabel)].filter(Boolean).join(" · ") || `结算 ${s.periodLabel}`,
          payerName: cleanText(contract?.companyEntityName),
          payeeName: cleanText(contract?.counterparty),
          projectId: s.projectId,
          projectName: projectName(s.projectId),
          amountText: formatCents(s.amountCents),
          currentNode: isConfirm ? "待合同主管确认归档" : "待上传结算签认件",
          nextAction: "查看结算归档进度",
          targetPath: `/结算管理/${encodeURIComponent(s.code)}`,
          stayedAt: s.updatedAt
        });
      }
    },

    // 7. 代付原债更正确认（company_transfer_original_debt_correction）
    async () => {
      if (!hasFindMany(prisma, "companyTransferOriginalDebtCorrection")) return;
      const rows = await prisma.companyTransferOriginalDebtCorrection.findMany({
        where: { status: "pending", requestedByUserId: userId },
        orderBy: { requestedAt: "desc" },
        take: 100,
        select: {
          id: true,
          outgoingEventId: true,
          reason: true,
          status: true,
          requestedByUserId: true,
          requestedAt: true
        }
      });
      for (const row of rows) {
        if (row.status !== "pending" || row.requestedByUserId !== userId) continue;
        pushStarted({
          id: `started:company_transfer_correction:${row.id}`,
          type: "approval",
          actionGroup: "review",
          businessType: "company_transfer_original_debt_correction",
          progressBusinessType: "company_transfer_original_debt_correction",
          progressBusinessId: row.id,
          progressInstanceId: `independent:company_transfer_original_debt_correction:${row.id}`,
          businessId: row.id,
          businessCode: "代付原债更正",
          businessStatus: row.status,
          title: `代付原债更正确认：${row.reason || "原债更正"}`,
          summary: cleanText(row.reason) ?? "代付原债更正",
          projectName: "公司资金往来",
          amountText: "详见更正详情",
          currentNode: "待财务主管确认",
          nextAction: "等待财务主管确认",
          targetPath: "/公司互转台账",
          stayedAt: row.requestedAt
        });
      }
    },

    // 8. 其他遗漏的进行中独立复核（零采收货复核、无票/票据例外、合同/条款/结算模板）
    async () => {
      const loadActiveSpotProcurementIds = async (procurementIds: string[]): Promise<Set<string> | null> => {
        const unique = [...new Set(procurementIds.filter(Boolean))];
        if (!unique.length) return new Set();
        if (!hasFindMany(prisma, "spotProcurement")) return null;
        const rows = await prisma.spotProcurement.findMany({
          where: { id: { in: unique }, status: "approved_in_progress" },
          select: { id: true, status: true }
        });
        return new Set(rows.filter((p) => p.status === "approved_in_progress").map((p) => p.id));
      };

      const [receiptRows, noInvoiceRows, exceptionRows] = await Promise.all([
        hasFindMany(prisma, "spotProcurementReceipt")
          ? prisma.spotProcurementReceipt.findMany({
              where: {
                status: "submitted",
                firstSubmittedAt: { not: null },
                OR: [{ submittedByUserId: userId }, { handlerUserId: userId }]
              },
              orderBy: { updatedAt: "desc" },
              take: 100,
              select: {
                id: true,
                projectId: true,
                procurementId: true,
                status: true,
                note: true,
                handlerUserId: true,
                submittedByUserId: true,
                firstSubmittedAt: true,
                updatedAt: true
              }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "noInvoiceConfirmation")
          ? prisma.noInvoiceConfirmation.findMany({
              where: { status: "pending_review", submittedByUserId: userId },
              orderBy: { updatedAt: "desc" },
              take: 100,
              select: { id: true, projectId: true, procurementId: true, reason: true, status: true, submittedByUserId: true, updatedAt: true }
            })
          : Promise.resolve([]),
        hasFindMany(prisma, "invoiceExceptionConfirmation")
          ? prisma.invoiceExceptionConfirmation.findMany({
              where: { status: "pending_review", submittedByUserId: userId },
              orderBy: { updatedAt: "desc" },
              take: 100,
              select: { id: true, projectId: true, procurementId: true, reason: true, status: true, submittedByUserId: true, updatedAt: true }
            })
          : Promise.resolve([])
      ]);

      const activeProcurementIds = await loadActiveSpotProcurementIds([
        ...receiptRows.map((r) => r.procurementId),
        ...noInvoiceRows.map((r) => r.procurementId),
        ...exceptionRows.map((r) => r.procurementId)
      ]);
      const isSpotRecordActive = (projectId: string, procurementId: string) => {
        if (spotPilot && !spotPilot.isEnabled(projectId)) return false;
        if (activeProcurementIds !== null && !activeProcurementIds.has(procurementId)) return false;
        return true;
      };

      for (const row of receiptRows) {
        if (
          row.status !== "submitted" ||
          !row.firstSubmittedAt ||
          (row.submittedByUserId !== userId && row.handlerUserId !== userId) ||
          !isSpotRecordActive(row.projectId, row.procurementId)
        ) {
          continue;
        }
        pushStarted({
          id: `started:receipt_review:${row.id}`,
          type: "approval",
          actionGroup: "review",
          businessType: "receipt_review",
          progressBusinessType: "receipt_review",
          progressBusinessId: row.id,
          progressInstanceId: `independent:receipt_review:${row.id}`,
          businessId: row.id,
          businessCode: "零采收货复核",
          businessStatus: row.status,
          title: "零星采购收货复核",
          summary: cleanText(row.note) ?? "零星采购收货复核",
          projectId: row.projectId,
          projectName: projectName(row.projectId),
          amountText: "详见收货单",
          currentNode: "待材料主管复核",
          nextAction: "查看收货复核进度",
          targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
          stayedAt: row.updatedAt
        });
      }

      for (const row of noInvoiceRows) {
        if (
          row.status !== "pending_review" ||
          row.submittedByUserId !== userId ||
          !isSpotRecordActive(row.projectId, row.procurementId)
        ) {
          continue;
        }
        pushStarted({
          id: `started:no_invoice:${row.id}`,
          type: "approval",
          actionGroup: "review",
          businessType: "no_invoice",
          progressBusinessType: "no_invoice",
          progressBusinessId: row.id,
          progressInstanceId: `independent:no_invoice:${row.id}`,
          businessId: row.id,
          businessCode: "无票据确认",
          businessStatus: row.status,
          title: `无票据确认：${row.reason || "无票说明"}`,
          summary: cleanText(row.reason) ?? "无票据确认",
          projectId: row.projectId,
          projectName: projectName(row.projectId),
          amountText: "详见采购单",
          currentNode: "待财务主管复核",
          nextAction: "等待财务主管复核",
          targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
          stayedAt: row.updatedAt
        });
      }

      for (const row of exceptionRows) {
        if (
          row.status !== "pending_review" ||
          row.submittedByUserId !== userId ||
          !isSpotRecordActive(row.projectId, row.procurementId)
        ) {
          continue;
        }
        pushStarted({
          id: `started:invoice_exception:${row.id}`,
          type: "approval",
          actionGroup: "review",
          businessType: "invoice_exception",
          progressBusinessType: "invoice_exception",
          progressBusinessId: row.id,
          progressInstanceId: `independent:invoice_exception:${row.id}`,
          businessId: row.id,
          businessCode: "票据例外确认",
          businessStatus: row.status,
          title: `票据例外确认：${row.reason || "票据例外说明"}`,
          summary: cleanText(row.reason) ?? "票据例外确认",
          projectId: row.projectId,
          projectName: projectName(row.projectId),
          amountText: "详见采购单",
          currentNode: "待财务主管复核",
          nextAction: "等待财务主管复核",
          targetPath: `/零星采购/${encodeURIComponent(row.procurementId)}`,
          stayedAt: row.updatedAt
        });
      }
    },
    async () => {
      const templateConfigs = [
        { model: "contractBusinessTemplateVersion", kind: "contract_template", title: "合同模板发布审核", path: "/合同模板库" },
        { model: "standardClauseVersion", kind: "standard_clause", title: "标准条款发布审核", path: "/合同模板库/标准条款" },
        { model: "settlementTemplateVersion", kind: "settlement_template", title: "结算模板发布审核", path: "/结算模板工作台" }
      ] as const;
      for (const cfg of templateConfigs) {
        if (!hasFindMany(prisma, cfg.model)) continue;
        const delegate = (prisma as unknown as Record<string, {
          findMany: (args: unknown) => Promise<Array<{ id: string; versionNo: number; status: string; submittedByUserId: string | null; updatedAt: Date }>>;
        }>)[cfg.model];
        const rows = await delegate.findMany({
          where: { status: "submitted", submittedByUserId: userId },
          orderBy: { updatedAt: "desc" },
          take: 50,
          select: { id: true, versionNo: true, status: true, submittedByUserId: true, updatedAt: true }
        });
        for (const row of rows) {
          if (row.status !== "submitted" || row.submittedByUserId !== userId) continue;
          pushStarted({
            id: `started:${cfg.kind}:${row.id}`,
            type: "approval",
            actionGroup: "review",
            businessType: cfg.kind,
            progressBusinessType: cfg.kind,
            progressBusinessId: row.id,
            progressInstanceId: `independent:${cfg.kind}:${row.id}`,
            businessId: row.id,
            businessCode: `V${row.versionNo}`,
            businessStatus: row.status,
            title: `${cfg.title}（V${row.versionNo}）`,
            projectName: "公司模板治理",
            amountText: "模板审核",
            currentNode: "待合同主管审核发布",
            nextAction: "等待合同主管审核发布",
            targetPath: cfg.path,
            stayedAt: row.updatedAt
          });
        }
      }
    }
  ];

  await Promise.all(collectors.map((run) => run()));
  return items;
}
