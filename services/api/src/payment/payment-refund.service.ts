import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from "@nestjs/common";
import { createHash, randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";
import { chinaDateOnly, requiredPastChinaDate, resolveEffectiveRoleKeys } from "@jiangkong/shared-domain";
import { AuditService } from "../audit/audit.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction, withSerializableRetry } from "../database/serializable-transaction";
import { currentPublicCashCustodian } from "../fund-account/public-cash-custodian";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import type { RecordPaymentRefundDto } from "./dto/record-payment-refund.dto";
import {
  netPaidAfterRefund,
  paymentStatusForNetPaid,
  remainingRefundableCents,
  settlementStatusForNetPaid
} from "./payment-financial-facts";
import {
  sumContractDueAllocatedCentsForSettlement,
  sumProjectProxyPaymentCents
} from "./payment-request-capacity";
import {
  appendPaymentFinancialFunding,
  applyExecutionLinkedLiabilityReduction,
  inspectBlockingFundAccountCorrection,
  isOpeningIncludedPaymentTreatment,
  readPaymentExecutionFundingAccount
} from "./payment-financial-funding";

const FINANCE_FACT_ROLES = ["finance_staff", "finance_director", "comprehensive_director"] as const;
const PAYMENT_FINANCE_ARCHIVE_TEMPLATE_KEY = "payment_finance_archive";
const PAYMENT_FINANCE_ARCHIVE_SUPERSEDED_TEMPLATE_KEY = "payment_finance_archive__superseded";
const PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE = "payment_request";
const PAYMENT_REQUEST_ARCHIVE_SUPERSEDED_BUSINESS_TYPE = "payment_request__superseded";

async function readRefundCapacity(tx: Prisma.TransactionClient, paymentId: string, executionId: string) {
  let rows: Array<{ effective_amount: bigint; effective_day: Date; refunded_amount: Prisma.Decimal }>;
  try {
    rows = await tx.$queryRaw`
      SELECT effective_amount, effective_day, refunded_amount FROM public.jg_read_payment_refund_capacity_v1(${paymentId}, ${executionId})
    `;
  } catch (error) {
    if (error instanceof Error && /payment_(?:refund_date|correction_history)_requires_review/.test(error.message)) {
      throw new ConflictException("历史付款或退款日期待核对，请先核对原始记录");
    }
    throw error;
  }
  if (rows.length !== 1) throw new ConflictException("付款退款额度无法核对，请刷新付款详情");
  return { effective: rows[0].effective_amount, effectiveDay: rows[0].effective_day, refunded: BigInt(rows[0].refunded_amount.toFixed(0)) };
}

function refundRejected(message: string) {
  return new ConflictException({ code: "PAYMENT_REFUND_REJECTED", message });
}

@Injectable()
export class PaymentRefundService {
  private readonly roles: CompanyRoleResolverService;
  private readonly visibility: ProjectVisibilityService;
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
    this.visibility = new ProjectVisibilityService(prisma);
  }

  private async requireFinanceActor(tx: Prisma.TransactionClient, actorUserId: string) {
    let roles: string[];
    try {
      roles = await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      throw new ForbiddenException("当前资金岗位已失效，不能登记退款");
    }
    if (!roles.some(role => (FINANCE_FACT_ROLES as readonly string[]).includes(role))) {
      throw new ForbiddenException("只有当前财务人员或综合部主管可以登记实际收到的退款");
    }
    return roles;
  }

  private async assertCanReadPaymentFinancial(
    tx: Prisma.TransactionClient,
    payment: { id: string; projectId: string },
    actorUserId: string
  ) {
    const actor = await tx.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (!actor?.isActive) {
      throw new ForbiddenException("当前账号已停用或不可用，无权查看付款退款与更正能力");
    }
    const roleScopes = await this.visibility.effectiveRoleScopesInTransaction(
      tx,
      actorUserId,
      payment.projectId
    );
    if (roleScopes.globalRoleKeys.includes("super_admin")) {
      throw new ForbiddenException("系统管理员账号不可查看业务付款退款与更正信息");
    }
    const visibleProjectIds = await this.visibility.businessProjectIdsInTransaction(
      tx,
      actorUserId
    );
    if (!visibleProjectIds.includes(payment.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的付款退款与更正信息");
    }
    const effectiveRoles = resolveEffectiveRoleKeys(
      roleScopes.globalRoleKeys,
      roleScopes.projectRoleKeys
    );
    const allowed = await sensitiveBusinessReadAllowed(
      tx,
      "payment_request",
      payment.id,
      actorUserId,
      effectiveRoles,
      null
    );
    if (!allowed) {
      throw new ForbiddenException("当前账号无权查看该付款申请的退款与更正信息");
    }
    return roleScopes.globalRoleKeys;
  }

  private async loadPayment(tx: Prisma.TransactionClient, paymentId: string) {
    const payment = await tx.paymentRequest.findFirst({
      where: { OR: [{ id: paymentId }, { code: paymentId }] }
    });
    if (!payment) throw new NotFoundException("付款申请不存在，请刷新付款台账");
    return payment;
  }

  private async executionAggregates(tx: Prisma.TransactionClient, paymentId: string) {
    const executions = await tx.paymentExecution.findMany({
      where: { paymentRequestId: paymentId },
      select: { id: true, amountCents: true, paidAt: true, executedByUserId: true, createdAt: true },
      orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }, { id: "asc" }]
    });
    const refunds = await tx.paymentExecutionRefund.findMany({
      where: { paymentRequestId: paymentId, executionType: "payment_execution" },
      select: {
        id: true,
        paymentExecutionId: true,
        amountCents: true,
        receivedAt: true,
        reason: true,
        evidenceReference: true,
        accountId: true,
        fundRegistrationId: true,
        recordedByUserId: true,
        createdAt: true
      },
      orderBy: [{ receivedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }]
    });
    return { executions, refunds };
  }

  private async loadConfirmedOutboundLoanOffset(tx: Prisma.TransactionClient, executionId: string) {
    const offsetClient = (tx as unknown as {
      paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
    }).paymentExecutionOutboundLoanOffset;
    if (typeof offsetClient?.findUnique !== "function") return null;
    const row = await offsetClient.findUnique({
      where: { paymentExecutionId: executionId },
      select: {
        id: true,
        code: true,
        counterpartyKey: true,
        borrowerNameSnapshot: true,
        cashPaidCents: true,
        offsetAmountCents: true,
        isCrossParty: true,
        status: true
      }
    });
    return row?.status === "confirmed" ? row : null;
  }

  async capability(paymentId: string, actorUserId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const payment = await this.loadPayment(tx, paymentId);
      const roles = await this.assertCanReadPaymentFinancial(tx, payment, actorUserId);
      const { executions, refunds } = await this.executionAggregates(tx, payment.id);
      const executionIds = executions.map(row => row.id);

      const refundedByExecution = new Map<string, bigint>();
      for (const refund of refunds) {
        if (!refund.paymentExecutionId) continue;
        refundedByExecution.set(refund.paymentExecutionId, (refundedByExecution.get(refund.paymentExecutionId) ?? 0n) + refund.amountCents);
      }
      const refundedCents = refunds.reduce((sum, refund) => sum + refund.amountCents, 0n);
      const capacities = await Promise.all(executions.map(execution => readRefundCapacity(tx, payment.id, execution.id)));

      // Pending corrections for each execution
      const pendingCorrectionRows = executionIds.length && typeof tx.paymentExecutionCorrection?.findMany === "function"
        ? await tx.paymentExecutionCorrection.findMany({
            where: { paymentExecutionId: { in: executionIds }, status: "pending_confirm" },
            select: { id: true, paymentExecutionId: true }
          })
        : [];
      const pendingCorrectionByExecution = new Map(pendingCorrectionRows.map(row => [row.paymentExecutionId, row.id]));

      // Confirmed outbound loan offsets for each execution
      const offsetClient = (tx as unknown as {
        paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
      }).paymentExecutionOutboundLoanOffset;
      const offsetRows = executionIds.length && typeof offsetClient?.findMany === "function"
        ? await offsetClient.findMany({
            where: { paymentExecutionId: { in: executionIds }, status: "confirmed" },
            select: {
              id: true,
              code: true,
              paymentExecutionId: true,
              counterpartyKey: true,
              borrowerNameSnapshot: true,
              cashPaidCents: true,
              offsetAmountCents: true,
              isCrossParty: true
            }
          })
        : [];
      const offsetByExecution = new Map(offsetRows.map(row => [row.paymentExecutionId, row]));

      // Attached bank fees (non-reversed) for read-only display hint & link
      const bankFeeClient = (tx as unknown as {
        bankFeeRegistration?: Prisma.TransactionClient["bankFeeRegistration"];
      }).bankFeeRegistration;
      const bankFeeRows = executionIds.length && typeof bankFeeClient?.findMany === "function"
        ? await bankFeeClient.findMany({
            where: {
              sourceBusinessType: "contract_payment_execution",
              sourceBusinessId: { in: executionIds },
              status: { not: "reversed" }
            },
            select: {
              id: true,
              code: true,
              sourceBusinessId: true,
              amountCents: true,
              status: true
            }
          })
        : [];
      const bankFeeByExecution = new Map(
        bankFeeRows
          .filter((row): row is typeof row & { sourceBusinessId: string } => Boolean(row.sourceBusinessId))
          .map(row => [row.sourceBusinessId, row])
      );

      // Load fund accounts to build selectable refund accounts & resolve refund account names
      const accountClient = (tx as unknown as {
        registeredFundAccount?: Prisma.TransactionClient["registeredFundAccount"];
      }).registeredFundAccount;
      const allAccounts = typeof accountClient?.findMany === "function"
        ? await accountClient.findMany({
            include: {
              company: { select: { id: true, name: true, isActive: true } },
              registrations: {
                where: { status: { in: ["confirmed", "pending_review"] } },
                orderBy: { version: "desc" },
                select: { id: true, kind: true, status: true, balanceYuan: true, asOfDate: true, version: true }
              }
            }
          })
        : [];

      const accountNameById = new Map<string, string>();
      const canOperateCompany = roles.includes("finance_staff") || roles.includes("finance_director");
      let isCurrentPublicCashCustodian = false;
      const refundAccounts: Array<{
        accountId: string;
        scopeKey: string;
        name: string;
        kind: "company" | "public_cash";
        eligible: boolean;
        blockedReason: string | null;
      }> = [];

      for (const acc of allAccounts) {
        const kind: "company" | "public_cash" = acc.kind === "public_cash" ? "public_cash" : "company";
        const name = kind === "public_cash" ? "公共现金" : (acc.company?.name?.trim() || "公司资金账户");
        accountNameById.set(acc.id, name);

        const activeAccount = kind === "public_cash" || Boolean(acc.company?.isActive);
        const latestConfirmed = acc.registrations.find(reg => reg.status === "confirmed") ?? null;
        const hasPendingCorrection = acc.registrations.some(reg => reg.kind === "correction" && reg.status === "pending_review");

        let roleAllowed = false;
        if (kind === "public_cash") {
          if (roles.includes("comprehensive_director")) {
            const custodianId = await currentPublicCashCustodian(tx, acc.id);
            if (custodianId === actorUserId) {
              isCurrentPublicCashCustodian = true;
              roleAllowed = true;
            }
          }
        } else {
          roleAllowed = canOperateCompany;
        }

        if (!roleAllowed || !activeAccount) continue;
        let eligible = true;
        let blockedReason: string | null = null;
        if (!latestConfirmed || latestConfirmed.balanceYuan === null) {
          eligible = false;
          blockedReason = "资金账户尚未核对登记余额";
        } else if (hasPendingCorrection) {
          eligible = false;
          blockedReason = "该资金账户存在待复核的余额更正，暂不可登记退款";
        }
        refundAccounts.push({
          accountId: acc.id,
          scopeKey: acc.scopeKey,
          name,
          kind,
          eligible,
          blockedReason
        });
      }

      // Resolve user names for executions & refunds
      const userIds = [
        ...new Set([
          ...executions.map(row => row.executedByUserId),
          ...refunds.map(row => row.recordedByUserId)
        ].filter((id): id is string => Boolean(id)))
      ];
      const userRows = userIds.length && typeof tx.user?.findMany === "function"
        ? await tx.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true } })
        : [];
      const userNameById = new Map(userRows.map(row => [row.id, row.name]));

      const canOperateAnyEligibleRefundAccount = refundAccounts.some(acc => acc.eligible);

      const executionViews = await Promise.all(executions.map(async (execution, index) => {
        const refunded = refundedByExecution.get(execution.id) ?? 0n;
        const effectiveAmount = capacities[index].effective;
        const effectiveDay = chinaDateOnly(capacities[index].effectiveDay);
        const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
        const offset = offsetByExecution.get(execution.id) ?? null;
        const bankFee = bankFeeByExecution.get(execution.id) ?? null;
        const pendingCorrectionId = pendingCorrectionByExecution.get(execution.id) ?? null;

        const isZeroCashFullOffset = Boolean(offset && offset.cashPaidCents === 0n);
        const cashBase = offset ? (offset.cashPaidCents < effectiveAmount ? offset.cashPaidCents : effectiveAmount) : effectiveAmount;
        const rawRemaining = remainingRefundableCents(cashBase, refunded);
        const cappedByPayment = rawRemaining > payment.paidAmountCents ? payment.paidAmountCents : rawRemaining;
        const refundableCents = cappedByPayment > 0n ? cappedByPayment : 0n;

        // Check blocking fund account corrections (for non-opening executions)
        const fundBlock =
          funding && !isOpeningIncludedPaymentTreatment(funding.openingTreatment)
            ? await inspectBlockingFundAccountCorrection(tx, {
                accountId: funding.accountId,
                checkCrossConfirmedCorrectionSinceRegistrationId: funding.balanceRegistrationId,
                actionLabel: "实付更正"
              })
            : { blockedByPendingReview: false, blockedByCrossCorrection: false, blockedReason: null };

        // Correction authority on this execution
        const actorMatchesExecutionAccount =
          funding?.accountKind === "public_cash"
            ? isCurrentPublicCashCustodian
            : canOperateCompany;

        let canCorrectExecution = actorMatchesExecutionAccount && Boolean(payment.contractId && payment.contractVersionId);
        let correctBlockedReason: string | null = null;
        if (!canCorrectExecution) {
          if (roles.includes("finance_accountant")) {
            correctBlockedReason = "会计岗位仅限只读查账，不能发起实付更正";
          } else if (funding?.accountKind === "public_cash") {
            correctBlockedReason = "公共现金实付更正仅限现任公共现金保管人（综合部主管）发起";
          } else if (roles.includes("comprehensive_director")) {
            correctBlockedReason = "综合部主管仅限操作公共现金，不能发起公司对公账户实付更正";
          } else {
            correctBlockedReason = "当前岗位无权发起实付更正";
          }
        } else if (pendingCorrectionId) {
          canCorrectExecution = false;
          correctBlockedReason = "该笔实付已有待财务主管复核的更正申请";
        } else if (fundBlock.blockedByPendingReview) {
          canCorrectExecution = false;
          correctBlockedReason = fundBlock.blockedReason;
        }

        // Refund capability on this execution
        let canRefundExecution = false;
        let refundBlockedReason: string | null = null;
        if (isZeroCashFullOffset) {
          refundBlockedReason = "该笔为全额抵扣对外出借（0元打款），没有实际现金支出，不可登记现金退款";
        } else if (payment.paidAmountCents <= 0n || refundableCents <= 0n) {
          refundBlockedReason = "本笔实付当前没有可退现金金额";
        } else if (!actorMatchesExecutionAccount && !canOperateAnyEligibleRefundAccount) {
          refundBlockedReason = roles.includes("finance_accountant")
            ? "会计岗位仅限只读查账，不能登记实际退款"
            : "当前岗位无权操作可收款资金账户";
        } else if (!canOperateAnyEligibleRefundAccount) {
          refundBlockedReason = "当前没有可用于收款的已核对资金账户（或账户存在待复核余额更正）";
        } else {
          canRefundExecution = true;
        }

        return {
          executionId: execution.id,
          batchLabel: `${payment.code} · 第${index + 1}笔`,
          paidAt: chinaDateOnly(execution.paidAt),
          amountCents: moneyCentsToApi(execution.amountCents),
          effectivePaidAt: effectiveDay,
          effectiveAmountCents: moneyCentsToApi(effectiveAmount),
          isCorrected: effectiveAmount !== execution.amountCents || effectiveDay !== chinaDateOnly(execution.paidAt),
          executedByUserId: execution.executedByUserId,
          executedByName: userNameById.get(execution.executedByUserId) ?? "原登记人",
          fundingAccountId: funding?.accountId ?? null,
          fundingAccountName: funding?.accountName ?? (funding?.accountId ? (accountNameById.get(funding.accountId) ?? null) : null),
          fundingAccountKind: funding?.accountKind ?? null,
          openingTreatment: funding?.openingTreatment ?? null,
          refundedCents: moneyCentsToApi(refunded),
          refundableCents: moneyCentsToApi(refundableCents),
          hasPendingCorrection: Boolean(pendingCorrectionId),
          pendingCorrectionId,
          canCorrectExecution,
          correctBlockedReason,
          canCorrectAmount: canCorrectExecution && !isZeroCashFullOffset && !fundBlock.blockedByCrossCorrection,
          correctAmountBlockedReason: isZeroCashFullOffset
            ? "全额抵扣对外出借（0元打款）仅允许更正付款日期，不支持直接更正金额"
            : fundBlock.blockedByCrossCorrection
              ? fundBlock.blockedReason
              : null,
          crossBalanceCorrectionBlocked: fundBlock.blockedByCrossCorrection,
          crossBalanceCorrectionReason: fundBlock.blockedByCrossCorrection ? fundBlock.blockedReason : null,
          pendingFundBalanceReviewBlocked: fundBlock.blockedByPendingReview,
          canRefundExecution,
          refundBlockedReason,
          outboundLoanOffset: offset
            ? {
                id: offset.id,
                code: offset.code,
                counterpartyKey: offset.counterpartyKey,
                borrowerName: offset.borrowerNameSnapshot,
                cashPaidCents: moneyCentsToApi(offset.cashPaidCents),
                offsetAmountCents: moneyCentsToApi(offset.offsetAmountCents),
                isCrossParty: offset.isCrossParty,
                isZeroCashFullOffset
              }
            : null,
          attachedBankFee: bankFee
            ? {
                id: bankFee.id,
                code: bankFee.code,
                amountCents: moneyCentsToApi(bankFee.amountCents),
                status: bankFee.status,
                detailPath: `/资金账户/银行扣费/${encodeURIComponent(bankFee.id)}`
              }
            : null
        };
      }));

      const canCorrectAny = executionViews.some(item => item.canCorrectExecution);
      const canRefundAny = executionViews.some(item => item.canRefundExecution);

      return {
        paymentId: payment.id,
        code: payment.code,
        status: payment.status,
        approvedAmountCents: moneyCentsToApi(payment.approvedAmountCents ?? payment.requestedAmountCents),
        paidAmountCents: moneyCentsToApi(payment.paidAmountCents),
        refundedCents: moneyCentsToApi(refundedCents),
        netPaidCents: moneyCentsToApi(payment.paidAmountCents),
        canRefund: canRefundAny,
        canCorrect: canCorrectAny,
        canConfirmCorrection: roles.includes("finance_director"),
        canRejectCorrection: roles.includes("finance_director"),
        executions: executionViews,
        refundAccounts,
        refunds: refunds.map(row => ({
          refundId: row.id,
          executionId: row.paymentExecutionId ?? "",
          amountCents: moneyCentsToApi(row.amountCents),
          receivedAt: chinaDateOnly(row.receivedAt),
          reason: row.reason,
          evidenceReference: row.evidenceReference ?? null,
          accountId: row.accountId ?? null,
          accountName: row.accountId ? (accountNameById.get(row.accountId) ?? null) : null,
          fundRegistrationId: row.fundRegistrationId ?? null,
          recordedByUserId: row.recordedByUserId,
          recordedByName: userNameById.get(row.recordedByUserId) ?? "登记人",
          createdAt: row.createdAt.toISOString()
        })),
        roles
      };
    });
  }

  async recordRefund(paymentId: string, executionId: string, actorUserId: string, input: RecordPaymentRefundDto) {
    const amountCents = parseMoneyCentsInput(input.amountCents, "退款金额", "退款金额必须大于 0，请填写有效金额（元）");
    if (amountCents <= 0n) throw new BadRequestException("退款金额必须大于 0");
    const reason = input.reason?.trim();
    if (!reason) throw new BadRequestException("请填写退款原因");
    let receivedAt: Date;
    try {
      receivedAt = requiredPastChinaDate(input.receivedAt, "退款到账日期");
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "退款到账日期不正确");
    }
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) throw new BadRequestException("请提供退款登记幂等键");

    try {
      return await withSerializableRetry(this.prisma, async tx => {
        const roles = await this.requireFinanceActor(tx, actorUserId);
        const payment = await this.loadPayment(tx, paymentId);
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${executionId} FOR UPDATE`);
        const execution = await tx.paymentExecution.findFirst({
          where: { id: executionId, paymentRequestId: payment.id }
        });
        if (!execution) throw new NotFoundException("待退款的实付记录不存在，请刷新付款详情");
        const fingerprint = this.fingerprint({ kind: "refund", paymentId: payment.id, executionId, actorUserId, amountCents: amountCents.toString(), receivedAt: chinaDateOnly(receivedAt), reason, accountId: input.accountId ?? null });
        const existing = await tx.paymentExecutionRefund.findUnique({ where: { idempotencyKey } });
        if (existing) {
          if (existing.paymentExecutionId !== execution.id || existing.payloadFingerprint !== fingerprint) {
            throw new ConflictException("退款登记幂等键已用于不同请求，请查询原结果");
          }
          return this.refundView(tx, existing, true);
        }
        if (payment.paidAmountCents <= 0n) throw new BadRequestException("该付款申请当前没有可退净已付金额");
        if (amountCents > payment.paidAmountCents) {
          throw new BadRequestException(`退款金额超过当前净已付，最多可退 ${this.formatYuan(payment.paidAmountCents)} 元`);
        }

        // 存在未冲销对外出借抵扣时，现金退款累计上限严格扣减抵扣部分（0元全额抵扣禁止现金退款）
        const confirmedOffset = await this.loadConfirmedOutboundLoanOffset(tx, execution.id);
        if (confirmedOffset && confirmedOffset.cashPaidCents === 0n) {
          throw new BadRequestException("该笔实付为全额抵扣对外出借（0元打款），没有实际现金支出，不可登记现金退款");
        }

        const capacity = await readRefundCapacity(tx, payment.id, execution.id);
        if (chinaDateOnly(receivedAt) < chinaDateOnly(capacity.effectiveDay)) {
          throw new BadRequestException("退款到账日期不能早于更正后的付款日期");
        }

        const cashCapCents =
          confirmedOffset && confirmedOffset.cashPaidCents < capacity.effective
            ? confirmedOffset.cashPaidCents
            : capacity.effective;
        const remaining = remainingRefundableCents(cashCapCents, capacity.refunded);
        if (amountCents > remaining) {
          if (confirmedOffset && confirmedOffset.cashPaidCents < capacity.effective) {
            throw new BadRequestException(
              `本笔实付含对外出借抵扣，现金退款累计不得超过实际现金打款 ${this.formatYuan(confirmedOffset.cashPaidCents)} 元，当前最多可退 ${this.formatYuan(remaining > 0n ? remaining : 0n)} 元`
            );
          }
          throw new BadRequestException(`累计退款不得超过本笔有效实付 ${this.formatYuan(capacity.effective)} 元，当前最多可退 ${this.formatYuan(remaining > 0n ? remaining : 0n)} 元`);
        }
        const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
        const accountId = input.accountId ?? funding?.accountId ?? null;
        if (!accountId) throw new BadRequestException("请选择实际收款的资金账户");

        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${payment.id} FOR UPDATE`);
        const currentPayment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: payment.id } });
        const newPaidCents = netPaidAfterRefund(currentPayment.paidAmountCents, amountCents);
        if (newPaidCents < 0n) throw new BadRequestException("退款金额超过当前净已付，请刷新后重试");
        const approvedCents = currentPayment.approvedAmountCents ?? currentPayment.requestedAmountCents;
        const newStatus = paymentStatusForNetPaid(
          newPaidCents,
          approvedCents,
          currentPayment.remainingWithdrawnCents
        );

        let settlement: { id: string; payableAmountCents: bigint; paidAmountCents: bigint } | null = null;
        if (currentPayment.settlementId) {
          await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Settlement" WHERE "id" = ${currentPayment.settlementId} FOR UPDATE`);
          const row = await tx.settlement.findUnique({ where: { id: currentPayment.settlementId }, select: { id: true, payableAmountCents: true, paidAmountCents: true } });
          if (row) settlement = row;
        }
        if (settlement && amountCents > settlement.paidAmountCents) {
          throw refundRejected("退款金额超过结算当前净已付，请核对原付款与结算记录");
        }

        const refundId = randomUUID();
        const linkedLiabilityReduction = await applyExecutionLinkedLiabilityReduction(tx, {
          executionId: execution.id,
          sourceType: "payment_refund",
          sourceAggregateId: refundId,
          reductionCents: amountCents,
          newNetEffectiveCashCents:
            cashCapCents > capacity.refunded + amountCents
              ? cashCapCents - (capacity.refunded + amountCents)
              : 0n,
          reason,
          actorUserId,
          confirmedAt: new Date()
        });
        const fundingResult = await appendPaymentFinancialFunding(tx, {
          kind: "payment_refund",
          direction: "credit",
          accountId,
          projectId: payment.projectId,
          executionId: execution.id,
          referenceId: refundId,
          reason,
          occurredOn: chinaDateOnly(receivedAt),
          amountCents,
          actorUserId,
          actorRoles: roles
        });
        const refund = await tx.paymentExecutionRefund.create({
          data: {
            id: refundId,
            idempotencyKey,
            paymentExecutionId: execution.id,
            paymentRequestId: payment.id,
            projectId: payment.projectId,
            accountId,
            fundRegistrationId: fundingResult.registrationId,
            amountCents,
            receivedAt: new Date(`${chinaDateOnly(receivedAt)}T00:00:00.000Z`),
            reason,
            evidenceReference: input.evidenceReference?.trim() || null,
            recordedByUserId: actorUserId,
            payloadFingerprint: fingerprint
          }
        });
        await tx.paymentRequest.update({
          where: { id: payment.id },
          data: { paidAmountCents: newPaidCents, status: newStatus }
        });
        if (settlement) {
          const newSettlementPaid = settlement.paidAmountCents - amountCents;
          const [proxyPaidCents, contractDueAllocatedCents] = await Promise.all([
            sumProjectProxyPaymentCents(tx, settlement.id),
            sumContractDueAllocatedCentsForSettlement(tx, settlement.id)
          ]);
          await tx.settlement.update({
            where: { id: settlement.id },
            data: {
              paidAmountCents: newSettlementPaid,
              status: settlementStatusForNetPaid(
                newSettlementPaid,
                settlement.payableAmountCents,
                proxyPaidCents + contractDueAllocatedCents
              )
            }
          });
        }
        await this.invalidateStaleFinanceArchivePdf(tx, {
          payment: { id: payment.id, code: payment.code, projectId: payment.projectId },
          actorUserId,
          executionId: execution.id,
          refundId: refund.id
        });
        await this.audit.record(tx, {
          actorUserId,
          action: "payment.execution.refund",
          businessType: "payment_request",
          businessId: payment.id,
          metadata: {
            code: payment.code,
            projectId: payment.projectId,
            executionId: execution.id,
            refundId: refund.id,
            amountCents: moneyCentsToApi(amountCents),
            receivedAt: chinaDateOnly(receivedAt),
            accountId,
            fundRegistrationId: fundingResult.registrationId,
            originalPaidCents: moneyCentsToApi(execution.amountCents),
            netPaidCents: moneyCentsToApi(newPaidCents),
            refundedCents: moneyCentsToApi(capacity.refunded + amountCents),
            ...(linkedLiabilityReduction.projectAdvanceAdjustmentId ||
            linkedLiabilityReduction.proxyPaymentReversalId
              ? {
                  linkedLiabilityReduction: {
                    projectAdvanceAdjustmentId: linkedLiabilityReduction.projectAdvanceAdjustmentId,
                    projectAdvanceAdjustmentCents: moneyCentsToApi(
                      linkedLiabilityReduction.projectAdvanceAdjustmentCents
                    ),
                    proxyPaymentReversalId: linkedLiabilityReduction.proxyPaymentReversalId,
                    proxyPaymentReversalCents: moneyCentsToApi(
                      linkedLiabilityReduction.proxyPaymentReversalCents
                    )
                  }
                }
              : {}),
            idempotencyKey
          }
        });
        return this.refundView(tx, refund, false);
      }, { timeout: 15_000 });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException || error instanceof ForbiddenException || error instanceof NotFoundException) throw error;
      const message = error instanceof Error ? error.message : "";
      if (message.includes("payment_execution_refund_cap_exceeded")) throw new BadRequestException("累计退款不得超过本笔有效实付");
      if (message.includes("payment_execution_refund_before_payment")) throw new BadRequestException("退款到账日期不能早于原付款日期");
      if (message.includes("payment_execution_refund_future_date")) throw new BadRequestException("退款到账日期不能晚于当前日期");
      if (message.includes("payment_execution_refund_is_append_only")) throw refundRejected("退款事实不可修改或删除");
      throw error;
    }
  }

  private async invalidateStaleFinanceArchivePdf(
    tx: Prisma.TransactionClient,
    input: {
      payment: { id: string; code: string; projectId: string };
      actorUserId: string;
      executionId: string;
      refundId: string;
    }
  ) {
    const pdfClient = (tx as unknown as {
      pdfDocument?: Prisma.TransactionClient["pdfDocument"];
    }).pdfDocument;
    if (
      typeof pdfClient?.findMany !== "function" ||
      typeof pdfClient?.updateMany !== "function"
    ) {
      return;
    }

    const stalePdfs = await pdfClient.findMany({
      where: {
        businessType: PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE,
        businessId: input.payment.id,
        templateKey: PAYMENT_FINANCE_ARCHIVE_TEMPLATE_KEY
      },
      select: { id: true, fileId: true }
    });
    if (!stalePdfs.length) {
      return;
    }

    const pdfDocumentIds = stalePdfs.map((doc) => doc.id);
    const fileIds = Array.from(new Set(stalePdfs.map((doc) => doc.fileId)));
    const archiveClient = (tx as unknown as {
      archiveRecord?: Prisma.TransactionClient["archiveRecord"];
    }).archiveRecord;
    const staleArchives =
      fileIds.length > 0 &&
      typeof archiveClient?.findMany === "function" &&
      typeof archiveClient?.updateMany === "function"
        ? await archiveClient.findMany({
            where: {
              businessType: PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE,
              businessId: input.payment.id,
              fileId: { in: fileIds }
            },
            select: { id: true, fileId: true }
          })
        : [];
    const archiveRecordIds = staleArchives.map((record) => record.id);

    await pdfClient.updateMany({
      where: {
        id: { in: pdfDocumentIds },
        businessType: PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE,
        businessId: input.payment.id,
        templateKey: PAYMENT_FINANCE_ARCHIVE_TEMPLATE_KEY
      },
      data: {
        templateKey: PAYMENT_FINANCE_ARCHIVE_SUPERSEDED_TEMPLATE_KEY
      }
    });
    if (archiveRecordIds.length > 0 && archiveClient?.updateMany) {
      await archiveClient.updateMany({
        where: {
          id: { in: archiveRecordIds },
          businessType: PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE,
          businessId: input.payment.id
        },
        data: {
          businessType: PAYMENT_REQUEST_ARCHIVE_SUPERSEDED_BUSINESS_TYPE
        }
      });
    }

    await this.audit.record(tx, {
      actorUserId: input.actorUserId,
      action: "payment.pdf_archive.invalidate",
      businessType: PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE,
      businessId: input.payment.id,
      metadata: {
        code: input.payment.code,
        projectId: input.payment.projectId,
        templateKey: PAYMENT_FINANCE_ARCHIVE_TEMPLATE_KEY,
        supersededTemplateKey: PAYMENT_FINANCE_ARCHIVE_SUPERSEDED_TEMPLATE_KEY,
        supersededBusinessType: PAYMENT_REQUEST_ARCHIVE_SUPERSEDED_BUSINESS_TYPE,
        reason: "payment_refund",
        refundId: input.refundId,
        executionId: input.executionId,
        pdfDocumentIds,
        archiveRecordIds,
        fileIds
      }
    });
  }

  private async refundView(tx: Prisma.TransactionClient, refund: {
    id: string; paymentExecutionId: string | null; paymentRequestId: string | null; amountCents: bigint;
    receivedAt: Date; accountId: string | null; fundRegistrationId: string | null;
  }, idempotent: boolean) {
    if (!refund.paymentExecutionId || !refund.paymentRequestId) throw new ConflictException("退款事实关联不完整，请核对原实付");
    const [execution, refunds, payment] = await Promise.all([
      tx.paymentExecution.findUniqueOrThrow({ where: { id: refund.paymentExecutionId }, select: { id: true, amountCents: true } }),
      tx.paymentExecutionRefund.aggregate({ where: { paymentExecutionId: refund.paymentExecutionId }, _sum: { amountCents: true } }),
      tx.paymentRequest.findUniqueOrThrow({ where: { id: refund.paymentRequestId }, select: { paidAmountCents: true, status: true, code: true } })
    ]);
    return {
      refundId: refund.id,
      paymentId: refund.paymentRequestId,
      code: payment.code,
      executionId: execution.id,
      amountCents: moneyCentsToApi(refund.amountCents),
      receivedAt: chinaDateOnly(refund.receivedAt),
      accountId: refund.accountId,
      fundRegistrationId: refund.fundRegistrationId,
      originalPaidCents: moneyCentsToApi(execution.amountCents),
      refundedCents: moneyCentsToApi(refunds._sum.amountCents ?? 0n),
      netPaidCents: moneyCentsToApi(payment.paidAmountCents),
      status: payment.status,
      idempotent
    };
  }

  private fingerprint(value: Record<string, unknown>) {
    return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
  }

  private formatYuan(cents: bigint) {
    const negative = cents < 0n;
    const absolute = negative ? -cents : cents;
    const yuan = absolute / 100n;
    const fraction = (absolute % 100n).toString().padStart(2, "0");
    return `${negative ? "-" : ""}${yuan}.${fraction}`;
  }
}
