import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { chinaDateOnly, requiredPastChinaDate, resolveEffectiveRoleKeys } from "@jiangkong/shared-domain";
import { createHash } from "node:crypto";
import { AuditService } from "../audit/audit.service";
import { AuthService } from "../auth/auth.service";
import { CompanyRoleResolverService } from "../auth/company-role-resolver.service";
import { ProjectVisibilityService } from "../auth/project-visibility.service";
import { sensitiveBusinessReadAllowed } from "../auth/sensitive-business-read";
import { PrismaService } from "../database/prisma.service";
import { runReadOnlyTransaction, withSerializableRetry } from "../database/serializable-transaction";
import { FundReceiptReviewNotificationService } from "../fund-account/fund-receipt-review-notification.service";
import { moneyCentsToApi, parseMoneyCentsInput } from "../money/decimal-money";
import type {
  AbandonPaymentCorrectionDto,
  ConfirmPaymentCorrectionDto,
  RejectPaymentCorrectionDto,
  RequestPaymentCorrectionDto,
  ResubmitPaymentCorrectionDto,
  UpdatePaymentCorrectionDraftDto,
  WithdrawPaymentCorrectionDto
} from "./dto/request-payment-correction.dto";
import {
  correctionDeltaCents,
  effectiveApprovedPayableCents,
  netPaidAfterCorrection,
  paymentStatusForNetPaid,
  settlementStatusForNetPaid
} from "./payment-financial-facts";
import {
  appendPaymentFinancialFunding,
  applyExecutionLinkedLiabilityReduction,
  assertNoBlockingFundAccountCorrection,
  assertPaymentFinancialAccountAuthority,
  computeAvailableProjectDebitYuan,
  isOpeningIncludedPaymentTreatment,
  planExecutionLinkedLiabilityReduction,
  readPaymentExecutionFundingAccount
} from "./payment-financial-funding";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "./registered-payment-funding";
import {
  acquireContributorLock,
  reverseOutboundLoanOffsetInTx
} from "./payment-outbound-loan-offset";
import {
  assertTextAgreementCapacity,
  lockContractPaymentCapacityRows,
  sumContractDueAllocatedCentsForSettlement,
  sumProjectProxyPaymentCents
} from "./payment-request-capacity";
import { assertContractAdvanceCapacityForExistingPayment } from "./contract-advance-capacity";
import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";
import {
  loadSignedSettlementPaymentBasis,
  paymentRequestOutstandingCents
} from "./signed-settlement-payment-capacity";

const REQUEST_ROLES = ["finance_staff", "finance_director", "comprehensive_director"] as const;
const PAYMENT_FINANCE_ARCHIVE_TEMPLATE_KEY = "payment_finance_archive";
const PAYMENT_FINANCE_ARCHIVE_SUPERSEDED_TEMPLATE_KEY = "payment_finance_archive__superseded";
const PAYMENT_REQUEST_ARCHIVE_BUSINESS_TYPE = "payment_request";
const PAYMENT_REQUEST_ARCHIVE_SUPERSEDED_BUSINESS_TYPE = "payment_request__superseded";

export function correctionDateColumn(value: Date): Date {
  return new Date(`${chinaDateOnly(value)}T00:00:00.000Z`);
}

type CorrectionDateEvidence = {
  id: string; paymentExecutionId: string; paymentRequestId: string; projectId: string; status: string; fundRegistrationId: string | null;
  confirmedByUserId?: string | null; confirmationKey?: string | null;
  originalAmountCents: bigint; correctedAmountCents: bigint; amountDeltaCents: bigint; originalPaidAt: Date; correctedPaidAt: Date;
  correctionReason: string; requestedByUserId: string; payloadFingerprint: string;
  originalSnapshot: Prisma.JsonValue; reversalSnapshot: Prisma.JsonValue; correctionSnapshot: Prisma.JsonValue;
};
type OriginalExecutionEvidence = {
  id: string; paymentRequestId: string; amountCents: bigint; paidAt: Date; executedByUserId: string; companyEntityIdSnapshot: string | null;
};

export function normalizeLegacyCorrectionDate<T extends CorrectionDateEvidence>(correction: T, execution: OriginalExecutionEvidence,
  fundingAccountId: string | null, proof?: { verifiedByDatabase: true }): T {
  const object = (value: Prisma.JsonValue): Prisma.JsonObject | null =>
    value && typeof value === "object" && !Array.isArray(value) ? value : null;
  const original = object(correction.originalSnapshot), reversal = object(correction.reversalSnapshot), corrected = object(correction.correctionSnapshot);
  if (original?.paidAt === chinaDateOnly(correction.originalPaidAt) && reversal?.paidAt === chinaDateOnly(correction.originalPaidAt) &&
      corrected?.paidAt === chinaDateOnly(correction.correctedPaidAt)) return correction;
  const conflict = () => new ConflictException("历史实付更正日期与快照不一致，请先核对历史账务");
  const validDay = (value: Prisma.JsonValue | undefined): value is string => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
    const date = new Date(`${value}T00:00:00.000Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
  };
  if (!original || !reversal || !corrected || !validDay(original.paidAt) || !validDay(corrected.paidAt)) throw conflict();
  const originalDay = original.paidAt, correctedDay = corrected.paidAt;
  const correctedColumn = correction.correctedPaidAt.toISOString().slice(0, 10);
  const previousDay = new Date(new Date(`${correctedDay}T00:00:00.000Z`).getTime() - 86400000).toISOString().slice(0, 10);
  const fingerprint = createHash("sha256").update(JSON.stringify({
    kind: "correction-request", paymentId: correction.paymentRequestId, executionId: correction.paymentExecutionId,
    actorUserId: correction.requestedByUserId, correctedAmountCents: correction.correctedAmountCents.toString(),
    correctedPaidAt: correctedDay, correctionReason: correction.correctionReason
  }), "utf8").digest("hex");
  const identityMatches = [original, reversal, corrected].every(snapshot =>
    snapshot.executionId === execution.id && snapshot.paymentRequestId === execution.paymentRequestId);
  if (!identityMatches || correction.paymentExecutionId !== execution.id || correction.paymentRequestId !== execution.paymentRequestId ||
      correction.originalAmountCents !== execution.amountCents || correction.amountDeltaCents !== correction.correctedAmountCents - correction.originalAmountCents ||
      original.entryKind !== "original" || original.projectId !== correction.projectId || original.amountCents !== correction.originalAmountCents.toString() ||
      original.executedByUserId !== execution.executedByUserId || original.companyEntityIdSnapshot !== execution.companyEntityIdSnapshot ||
      original.fundingAccountId !== fundingAccountId || original.correctionOf !== null ||
      reversal.entryKind !== "reversal" || reversal.amountCents !== correction.originalAmountCents.toString() || reversal.paidAt !== originalDay ||
      reversal.reason !== correction.correctionReason || reversal.adjusts !== "original" ||
      corrected.entryKind !== "correction" || corrected.amountCents !== correction.correctedAmountCents.toString() ||
      corrected.reason !== correction.correctionReason || corrected.adjusts !== "original" ||
      originalDay !== chinaDateOnly(execution.paidAt) || correction.originalPaidAt.toISOString().slice(0, 10) !== execution.paidAt.toISOString().slice(0, 10) ||
      ![correctedDay, previousDay].includes(correctedColumn) || fingerprint !== correction.payloadFingerprint) throw conflict();
  if (correction.status === "confirmed" && (correction.fundRegistrationId || (fundingAccountId && correction.amountDeltaCents !== 0n)) && !proof?.verifiedByDatabase) {
    throw new ConflictException("历史实付更正的资金登记日期需人工核对，暂不能继续办理");
  }
  return { ...correction, originalPaidAt: new Date(`${originalDay}T00:00:00.000Z`), correctedPaidAt: new Date(`${correctedDay}T00:00:00.000Z`) };
}

export function resolveCorrectionState(execution: { amountCents: bigint; paidAt: Date }, rows: Array<{ originalAmountCents: bigint; correctedAmountCents: bigint; amountDeltaCents: bigint; originalPaidAt: Date; correctedPaidAt: Date }>) {
  const conflict = () => new ConflictException("历史实付更正的顺序或前态不明确，请先核对历史账务");
  const nodes = new Map<string, { amountCents: bigint; paidAt: Date; incoming: number; outgoing: number; neighbors: Set<string> }>();
  const node = (amountCents: bigint, paidAt: Date) => {
    const key = `${amountCents}:${chinaDateOnly(paidAt)}`;
    if (!nodes.has(key)) nodes.set(key, { amountCents, paidAt, incoming: 0, outgoing: 0, neighbors: new Set() });
    return key;
  };
  const start = node(execution.amountCents, execution.paidAt);
  for (const row of rows) {
    if (row.amountDeltaCents !== row.correctedAmountCents - row.originalAmountCents) throw conflict();
    const from = node(row.originalAmountCents, row.originalPaidAt);
    const to = node(row.correctedAmountCents, row.correctedPaidAt);
    nodes.get(from)!.outgoing++;
    nodes.get(to)!.incoming++;
    nodes.get(from)!.neighbors.add(to);
    nodes.get(to)!.neighbors.add(from);
  }
  const visited = new Set<string>();
  const pending = [start];
  while (pending.length) {
    const key = pending.pop()!;
    if (visited.has(key)) continue;
    visited.add(key);
    for (const neighbor of nodes.get(key)!.neighbors) pending.push(neighbor);
  }
  if (visited.size !== nodes.size) throw conflict();
  let end: string | undefined;
  let hasStartDifference = false;
  for (const [key, value] of nodes) {
    const difference = value.outgoing - value.incoming;
    if (difference === 1 && key === start) hasStartDifference = true;
    else if (difference === -1 && end === undefined) end = key;
    else if (difference !== 0) throw conflict();
  }
  if (hasStartDifference !== (end !== undefined)) throw conflict();
  const result = nodes.get(end ?? start)!;
  return { amountCents: result.amountCents, paidAt: result.paidAt };
}

@Injectable()
export class PaymentCorrectionService {
  private readonly roles: CompanyRoleResolverService;
  private readonly visibility: ProjectVisibilityService;
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    @Optional() private readonly reviewNotifications?: FundReceiptReviewNotificationService
  ) {
    this.roles = new CompanyRoleResolverService(prisma);
    this.visibility = new ProjectVisibilityService(prisma);
  }

  private async roleKeys(tx: Prisma.TransactionClient, actorUserId: string) {
    try {
      return await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      throw new ForbiddenException("当前资金岗位已失效，不能办理实付更正");
    }
  }

  private async roleKeysOrEmpty(tx: Prisma.TransactionClient, actorUserId: string): Promise<string[]> {
    try {
      return await this.roles.resolveActiveRoleScopesInTransaction(tx, actorUserId);
    } catch {
      return [];
    }
  }

  private async requireRequestActor(tx: Prisma.TransactionClient, actorUserId: string) {
    const roles = await this.roleKeys(tx, actorUserId);
    if (!roles.some(role => (REQUEST_ROLES as readonly string[]).includes(role))) {
      throw new ForbiddenException("只有当前财务人员或综合部主管可以发起实付更正");
    }
    return roles;
  }

  private async requireDirector(tx: Prisma.TransactionClient, actorUserId: string) {
    const roles = await this.roleKeys(tx, actorUserId);
    if (!roles.includes("finance_director")) throw new ForbiddenException("只有当前财务主管可以复核实付更正");
    return roles;
  }

  private fingerprint(value: Record<string, unknown>) {
    return createHash("sha256").update(JSON.stringify(value), "utf8").digest("hex");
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
        status: true
      }
    });
    return row?.status === "confirmed" ? row : null;
  }

  private async loadUserNames(tx: Prisma.TransactionClient, userIds: Array<string | null | undefined>) {
    const unique = [...new Set(userIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0))];
    if (!unique.length) return new Map<string, string>();
    const userClient = (tx as unknown as {
      user?: {
        findMany?: Prisma.TransactionClient["user"]["findMany"];
      };
    }).user;
    if (typeof userClient?.findMany !== "function") return new Map<string, string>();
    const rows = await userClient.findMany({
      where: { id: { in: unique } },
      select: { id: true, name: true }
    });
    return new Map(rows.map(row => [row.id, row.name]));
  }

  private async normalizedCorrection(tx: Prisma.TransactionClient,
    correction: Prisma.PaymentExecutionCorrectionGetPayload<Record<string, never>>,
    execution: OriginalExecutionEvidence, fundingAccountId: string | null) {
    const snapshot = correction.correctionSnapshot;
    const snapshotDate = snapshot && typeof snapshot === "object" && !Array.isArray(snapshot) ? snapshot.paidAt : undefined;
    const original = correction.originalSnapshot;
    const originalDate = original && typeof original === "object" && !Array.isArray(original) ? original.paidAt : undefined;
    const offset = snapshotDate !== chinaDateOnly(correction.correctedPaidAt) || originalDate !== chinaDateOnly(correction.originalPaidAt);
    if (offset && correction.status === "confirmed" && (correction.fundRegistrationId || (fundingAccountId && correction.amountDeltaCents !== 0n))) {
      let verified: Array<{ correction_id: string; original_amount: bigint; corrected_amount: bigint; original_day: Date; corrected_day: Date }>;
      try {
        verified = await tx.$queryRaw`
          SELECT correction_id, original_amount, corrected_amount, original_day, corrected_day
          FROM public.jg_read_payment_projection_corrections_v1(${correction.projectId}, ARRAY[${execution.id}]::text[], clock_timestamp())
        `;
      } catch (error) {
        if (error instanceof Error && error.message.includes("payment_correction_history_requires_review")) {
          throw new ConflictException("历史实付更正的资金登记日期需人工核对，暂不能继续办理");
        }
        throw error;
      }
      const row = verified.find(item => item.correction_id === correction.id);
      if (!row || row.original_amount !== correction.originalAmountCents || row.corrected_amount !== correction.correctedAmountCents ||
          chinaDateOnly(row.original_day) !== originalDate || chinaDateOnly(row.corrected_day) !== snapshotDate) {
        throw new ConflictException("历史实付更正的资金登记日期需人工核对，暂不能继续办理");
      }
      return normalizeLegacyCorrectionDate(correction, execution, fundingAccountId, { verifiedByDatabase: true });
    }
    return normalizeLegacyCorrectionDate(correction, execution, fundingAccountId);
  }

  private async currentExecutionState(tx: Prisma.TransactionClient, execution: OriginalExecutionEvidence) {
    const rows = await tx.paymentExecutionCorrection.findMany({
      where: { paymentExecutionId: execution.id, status: "confirmed" }
    });
    const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
    const normalized = await Promise.all(rows.map(row => this.normalizedCorrection(tx, row, execution, funding?.accountId ?? null)));
    return resolveCorrectionState(execution, normalized);
  }

  async request(paymentId: string, executionId: string, actorUserId: string, input: RequestPaymentCorrectionDto) {
    const correctedAmountCents = parseMoneyCentsInput(input.correctedAmountCents, "更正后的金额", "更正后的金额必须大于 0，请填写有效金额（元）");
    if (correctedAmountCents <= 0n) throw new BadRequestException("更正后的实付金额必须大于 0");
    const correctionReason = input.correctionReason?.trim();
    if (!correctionReason) throw new BadRequestException("请填写更正原因");
    let correctedPaidAt: Date;
    try {
      correctedPaidAt = requiredPastChinaDate(input.correctedPaidAt, "更正后的付款日期");
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "更正后的付款日期不正确");
    }
    const idempotencyKey = input.idempotencyKey?.trim();
    if (!idempotencyKey) throw new BadRequestException("请提供更正申请幂等键");

    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.requireRequestActor(tx, actorUserId);
      const payment = await tx.paymentRequest.findFirst({ where: { OR: [{ id: paymentId }, { code: paymentId }] } });
      if (!payment) throw new NotFoundException("付款申请不存在，请刷新付款详情");
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${executionId} FOR UPDATE`);
      const execution = await tx.paymentExecution.findFirst({ where: { id: executionId, paymentRequestId: payment.id } });
      if (!execution) throw new NotFoundException("待更正的实付记录不存在，请刷新付款详情");
      const fingerprint = this.fingerprint({
        kind: "correction-request", paymentId: payment.id, executionId, actorUserId,
        correctedAmountCents: correctedAmountCents.toString(), correctedPaidAt: chinaDateOnly(correctedPaidAt), correctionReason
      });
      const existing = await tx.paymentExecutionCorrection.findUnique({ where: { idempotencyKey } });
      if (existing) {
        if (existing.paymentExecutionId !== execution.id || existing.payloadFingerprint !== fingerprint) {
          throw new ConflictException("更正申请幂等键已用于不同请求，请查询原结果");
        }
        return this.view(tx, existing, true, actorUserId, actorRoles);
      }
      const open = await tx.paymentExecutionCorrection.findFirst({ where: { paymentExecutionId: execution.id, status: "pending_confirm" } });
      if (open) throw new ConflictException("该实付已有待财务主管确认的更正，请先完成或等待处理");

      const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
      if (funding?.accountKind) {
        await assertPaymentFinancialAccountAuthority(tx, {
          mode: "request_correction",
          accountId: funding.accountId,
          accountKind: funding.accountKind,
          actorUserId,
          actorRoles
        });
      } else if (!funding && !actorRoles.some(role => role === "finance_staff" || role === "finance_director")) {
        throw new ForbiddenException("综合部主管仅限操作公共现金，不能发起公司对公付款的实付更正");
      }

      const current = await this.currentExecutionState(tx, execution);
      const originalPaidAt = chinaDateOnly(current.paidAt);
      if (current.amountCents === correctedAmountCents && originalPaidAt === chinaDateOnly(correctedPaidAt)) {
        throw new BadRequestException("更正后的金额和日期与当前实付相同，无需更正");
      }
      const approvedCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
      const nextPaid = netPaidAfterCorrection(payment.paidAmountCents, current.amountCents, correctedAmountCents);
      const amountDeltaCents = correctionDeltaCents(current.amountCents, correctedAmountCents);
      if (payment.contractId === null || payment.contractVersionId === null) {
        throw new ConflictException("付款更正仅适用于系统内已绑定合同的付款申请");
      }

      // 0元现金全额抵扣对外出借的实付禁止更正金额（防止冲销抵扣后产生无资金对应的悬空已付）
      const confirmedOffset = await this.loadConfirmedOutboundLoanOffset(tx, execution.id);
      if (amountDeltaCents !== 0n && confirmedOffset && confirmedOffset.cashPaidCents === 0n) {
        throw new ConflictException(
          "全额抵扣对外出借（0元打款）的实付记录不支持直接更正金额，避免冲销抵扣后出现无资金对应的已付金额；如需调整付款日期，请保持金额不变仅更正日期"
        );
      }

      // 前置校验：已退款下限与最早退款日
      let refundedTotalCents = 0n;
      const refundClient = (tx as unknown as {
        paymentExecutionRefund?: { aggregate?: Prisma.TransactionClient["paymentExecutionRefund"]["aggregate"] };
      }).paymentExecutionRefund;
      if (typeof refundClient?.aggregate === "function") {
        const refunds = await refundClient.aggregate({
          where: { executionType: "payment_execution", paymentExecutionId: execution.id },
          _sum: { amountCents: true }
        });
        refundedTotalCents = refunds._sum.amountCents ?? 0n;
        if (correctedAmountCents < refundedTotalCents) {
          throw new ConflictException("更正后的实付金额不能低于本笔已退款金额");
        }
      }
      let capacity: Array<{ first_refund_day?: Date | null }> = [];
      try {
        capacity = await tx.$queryRaw`
          SELECT first_refund_day FROM public.jg_read_payment_refund_capacity_v1(${payment.id}, ${execution.id})
        `;
      } catch (error) {
        if (error instanceof Error && /payment_(?:refund_date|correction_history)_requires_review/.test(error.message)) {
          throw new ConflictException("历史付款或退款日期待核对，请先核对原始记录");
        }
        throw error;
      }
      if (capacity.length === 1 && capacity[0].first_refund_day && chinaDateOnly(correctedPaidAt) > chinaDateOnly(capacity[0].first_refund_day)) {
        throw new ConflictException("更正后的付款日期不能晚于已收到退款的日期");
      }

      await this.assertCorrectionCapacity(tx, {
        payment: { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
        approvedCents,
        currentAmountCents: current.amountCents,
        amountDeltaCents,
        nextPaid,
        lock: false
      });

      // 前置校验：非期初实付的资金账户待复核/跨已确认余额盘点拦截、核对日防错与项目可用余额充足性校验
      const adjustsFundAccount = Boolean(funding && !isOpeningIncludedPaymentTreatment(funding.openingTreatment));
      const effectiveCashDeltaCents =
        amountDeltaCents !== 0n && confirmedOffset
          ? (adjustsFundAccount ? correctedAmountCents - confirmedOffset.cashPaidCents : 0n)
          : (adjustsFundAccount ? amountDeltaCents : 0n);
      if (effectiveCashDeltaCents !== 0n && funding) {
        await assertNoBlockingFundAccountCorrection(tx, {
          accountId: funding.accountId,
          checkCrossConfirmedCorrectionSinceRegistrationId: funding.balanceRegistrationId,
          actionLabel: "实付更正"
        });
        const regClient = (tx as unknown as {
          fundAccountBalanceRegistration?: {
            findFirst?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findFirst"];
            findMany?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findMany"];
          };
          registeredFundPaymentAllocation?: { findMany?: unknown };
          registeredFundTransferLine?: { findMany?: unknown };
          fundAccountSourceBatch?: { findMany?: unknown };
        });
        if (
          typeof regClient.fundAccountBalanceRegistration?.findFirst === "function" &&
          typeof regClient.fundAccountBalanceRegistration?.findMany === "function" &&
          typeof regClient.registeredFundPaymentAllocation?.findMany === "function" &&
          typeof regClient.registeredFundTransferLine?.findMany === "function" &&
          typeof regClient.fundAccountSourceBatch?.findMany === "function"
        ) {
          const currentReg = await regClient.fundAccountBalanceRegistration.findFirst({
            where: { accountId: funding.accountId, status: "confirmed" },
            orderBy: { version: "desc" },
            include: { sources: true }
          });
          if (!currentReg || currentReg.balanceYuan === null) {
            throw new ConflictException("资金账户尚未核对登记余额，不能直接发起金额更正");
          }
          if (currentReg.asOfDate && chinaDateOnly(correctedPaidAt) < currentReg.asOfDate) {
            throw new ConflictException(
              `更正后的付款日期（${chinaDateOnly(correctedPaidAt)}）早于该资金账户最近余额核对日期（${currentReg.asOfDate}），不能直接调动当前实时资金账户余额`
            );
          }
          if (effectiveCashDeltaCents > 0n) {
            const amountYuan = new RegisteredBalanceDecimal(effectiveCashDeltaCents.toString()).div(100);
            const available = await availableRegisteredBalance(tx, currentReg);
            if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
              throw new ConflictException("资金账户可用余额不足，请先核对实际资金");
            }
            const projectEligibleAvailable = computeAvailableProjectDebitYuan(available, payment.projectId);
            if (projectEligibleAvailable.lt(amountYuan)) {
              throw new ConflictException(
                "本项目及公司统筹可用资金来源不足以冲减本次调增更正（严禁挪用其他项目专款或公司日常资金），请先核对资金登记"
              );
            }
          }
        }
      }

      // 前置校验：调减更正时同步核查关联公司垫资与跨公司代付往来是否可安全扣减（防负余额）。
      // 若原实付含已确认对外出借抵扣且本次存在金额更正，confirm() 会冲销该抵扣并按
      // correctedAmountCents - confirmedOffset.cashPaidCents 调整资金账，因此实际现金减少额为
      // effectiveCashReductionCents（而非简单取 -amountDeltaCents），与 confirm() 保持完全一致（P0-7）。
      const effectiveCashReductionCents =
        amountDeltaCents !== 0n && confirmedOffset
          ? effectiveCashDeltaCents < 0n
            ? -effectiveCashDeltaCents
            : 0n
          : amountDeltaCents < 0n
            ? -amountDeltaCents
            : 0n;
      if (effectiveCashReductionCents > 0n) {
        const netAfterReduction = correctedAmountCents - refundedTotalCents;
        await planExecutionLinkedLiabilityReduction(tx, {
          executionId: execution.id,
          reductionCents: effectiveCashReductionCents,
          newNetEffectiveCashCents: netAfterReduction > 0n ? netAfterReduction : 0n
        });
      }

      const originalSnapshot = {
        entryKind: "original", executionId: execution.id, paymentRequestId: payment.id, projectId: payment.projectId,
        amountCents: moneyCentsToApi(current.amountCents), paidAt: originalPaidAt,
        executedByUserId: execution.executedByUserId, companyEntityIdSnapshot: execution.companyEntityIdSnapshot,
        fundingAccountId: funding?.accountId ?? null, correctionOf: null
      };
      const reversalSnapshot = {
        entryKind: "reversal", executionId: execution.id, paymentRequestId: payment.id,
        amountCents: moneyCentsToApi(current.amountCents), paidAt: originalPaidAt,
        reason: correctionReason, adjusts: "original"
      };
      const correctionSnapshot = {
        entryKind: "correction", executionId: execution.id, paymentRequestId: payment.id,
        amountCents: moneyCentsToApi(correctedAmountCents), paidAt: chinaDateOnly(correctedPaidAt),
        reason: correctionReason, adjusts: "original"
      };
      const correction = await tx.paymentExecutionCorrection.create({
        data: {
          idempotencyKey,
          paymentExecutionId: execution.id,
          paymentRequestId: payment.id,
          projectId: payment.projectId,
          status: "pending_confirm",
          correctionReason,
          originalAmountCents: current.amountCents,
          correctedAmountCents,
          amountDeltaCents,
          originalPaidAt: correctionDateColumn(current.paidAt),
          correctedPaidAt: correctionDateColumn(correctedPaidAt),
          originalSnapshot,
          reversalSnapshot,
          correctionSnapshot,
          requestedByUserId: actorUserId,
          payloadFingerprint: fingerprint
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.request",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code, projectId: payment.projectId, executionId: execution.id,
          correctionId: correction.id, originalAmountCents: moneyCentsToApi(current.amountCents),
          correctedAmountCents: moneyCentsToApi(correctedAmountCents), amountDeltaCents: moneyCentsToApi(amountDeltaCents),
          originalPaidAt, correctedPaidAt: chinaDateOnly(correctedPaidAt), correctionReason, idempotencyKey
        }
      });
      if (this.reviewNotifications) {
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "payment_execution_correction",
          businessId: correction.id,
          revision: 1,
          actorUserId
        });
      }
      return this.view(tx, correction, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async confirm(correctionId: string, actorUserId: string, input: ConfirmPaymentCorrectionDto) {
    const confirmationKey = input.idempotencyKey?.trim();
    if (!confirmationKey) throw new BadRequestException("请提供更正确认幂等键");
    if (!input.confirmationPassword?.trim()) throw new BadRequestException("确认实付更正需要当前登录密码");

    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.requireDirector(tx, actorUserId);

      // Strict Batch-2 lock order: acquire RegisteredPrincipalContributorLock(counterpartyKey)
      // BEFORE locking PaymentExecutionCorrection / PaymentExecution / PaymentRequest / RegisteredFundAccount.
      const offsetClient = (tx as unknown as {
        paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
      }).paymentExecutionOutboundLoanOffset;
      if (typeof offsetClient?.findUnique === "function") {
        const peekCorrection = await tx.paymentExecutionCorrection.findUnique({
          where: { id: correctionId },
          select: { paymentExecutionId: true, status: true, amountDeltaCents: true }
        });
        if (peekCorrection?.status === "pending_confirm" && peekCorrection.amountDeltaCents !== 0n) {
          const peekOffset = await offsetClient.findUnique({
            where: { paymentExecutionId: peekCorrection.paymentExecutionId },
            select: { counterpartyKey: true, status: true }
          });
          if (peekOffset?.status === "confirmed") {
            await acquireContributorLock(tx, peekOffset.counterpartyKey);
          }
        }
      }

      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.status === "confirmed") {
        if (correction.confirmationKey !== confirmationKey || correction.confirmedByUserId !== actorUserId) {
          throw new ConflictException("该实付更正已由其他确认动作完成");
        }
        return this.view(tx, correction, true, actorUserId, actorRoles);
      }
      if (correction.status === "rejected") {
        throw new ConflictException("该实付更正已被驳回，不能再确认");
      }
      if (correction.status !== "pending_confirm") {
        throw new ConflictException("仅待财务主管确认的实付更正可复核确认");
      }
      const execution = await tx.paymentExecution.findUniqueOrThrow({ where: { id: correction.paymentExecutionId } });
      const selfReview = correction.requestedByUserId === actorUserId || execution.executedByUserId === actorUserId;
      const selfReviewReason = input.selfReviewReason?.trim();
      if (selfReview && !selfReviewReason) {
        throw new BadRequestException("本人为实付创建人或更正发起人时，必须填写自审原因");
      }
      await this.auth.confirmPassword(actorUserId, input.confirmationPassword, tx);

      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${correction.paymentExecutionId} FOR UPDATE`);
      const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
      const effectiveCorrection = normalizeLegacyCorrectionDate(correction, execution, funding?.accountId ?? null);
      const current = await this.currentExecutionState(tx, execution);
      if (current.amountCents !== effectiveCorrection.originalAmountCents || chinaDateOnly(current.paidAt) !== chinaDateOnly(effectiveCorrection.originalPaidAt)) {
        throw new ConflictException("实付更正前态已变化，请先核对历史账务");
      }

      // 0元现金全额抵扣对外出借的实付禁止金额更正
      if (correction.amountDeltaCents !== 0n) {
        const confirmedOffset = await this.loadConfirmedOutboundLoanOffset(tx, execution.id);
        if (confirmedOffset && confirmedOffset.cashPaidCents === 0n) {
          throw new ConflictException(
            "全额抵扣对外出借（0元打款）的实付记录不支持更正金额，请先驳回本条更正申请"
          );
        }
      }

      const refunds = await tx.paymentExecutionRefund.aggregate({
        where: { executionType: "payment_execution", paymentExecutionId: execution.id },
        _sum: { amountCents: true }
      });
      if (correction.correctedAmountCents < (refunds._sum.amountCents ?? 0n)) {
        throw new ConflictException("更正后的实付金额不能低于本笔已退款金额");
      }
      let capacity: Array<{ first_refund_day: Date | null }>;
      try {
        capacity = await tx.$queryRaw`
          SELECT first_refund_day FROM public.jg_read_payment_refund_capacity_v1(${correction.paymentRequestId}, ${execution.id})
        `;
      } catch (error) {
        if (error instanceof Error && /payment_(?:refund_date|correction_history)_requires_review/.test(error.message)) {
          throw new ConflictException("历史付款或退款日期待核对，请先核对原始记录");
        }
        throw error;
      }
      if (capacity.length !== 1) throw new ConflictException("付款退款日期无法核对，请刷新付款详情");
      if (capacity[0].first_refund_day && chinaDateOnly(effectiveCorrection.correctedPaidAt) > chinaDateOnly(capacity[0].first_refund_day)) {
        throw new ConflictException("更正后的付款日期不能晚于已收到退款的日期");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentRequest" WHERE "id" = ${correction.paymentRequestId} FOR UPDATE`);
      const payment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: correction.paymentRequestId } });
      const nextPaid = netPaidAfterCorrection(payment.paidAmountCents, correction.originalAmountCents, correction.correctedAmountCents);
      const approvedCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
      if (payment.contractId === null || payment.contractVersionId === null) {
        throw new ConflictException("付款更正仅适用于系统内已绑定合同的付款申请");
      }
      const { settlement, settlementPaid } = await this.assertCorrectionCapacity(tx, {
        payment: { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
        approvedCents,
        currentAmountCents: correction.originalAmountCents,
        amountDeltaCents: correction.amountDeltaCents,
        nextPaid,
        lock: true
      });

      const [{ confirmedAt }] = await tx.$queryRaw<Array<{ confirmedAt: Date }>>`
        SELECT clock_timestamp() AS "confirmedAt"
      `;

      const reversedOutboundLoanOffset =
        correction.amountDeltaCents !== 0n
          ? await reverseOutboundLoanOffsetInTx(tx, {
              executionId: execution.id,
              correctionId: correction.id,
              correctionReason: correction.correctionReason,
              actorUserId,
              reversedAt: confirmedAt
            })
          : null;

      // 期初已含（openingTreatment === "included" / "included_in_opening"）的历史实付不扣减也不回补当前系统资金账户余额。
      // When a non-opening mixed execution's outbound-loan offset is reversed in the same correction,
      // the fund account had originally deducted only `cashPaidCents` (not full `amountCents`),
      // so the net cash adjustment is `correctedAmountCents - cashPaidCents`.
      const isOpeningIncluded = Boolean(funding && isOpeningIncludedPaymentTreatment(funding.openingTreatment));
      const adjustsFundAccount = Boolean(funding && !isOpeningIncluded);
      const effectiveCashDeltaCents = reversedOutboundLoanOffset
        ? adjustsFundAccount
          ? correction.correctedAmountCents - reversedOutboundLoanOffset.cashPaidCents
          : 0n
        : adjustsFundAccount
          ? correction.amountDeltaCents
          : 0n;

      let fundRegistrationId: string | null = null;
      if (effectiveCashDeltaCents !== 0n && funding) {
        const result = await appendPaymentFinancialFunding(tx, {
          kind: "payment_correction",
          direction: effectiveCashDeltaCents > 0n ? "debit" : "credit",
          accountId: funding.accountId,
          projectId: correction.projectId,
          executionId: correction.paymentExecutionId,
          referenceId: correction.id,
          reason: correction.correctionReason,
          occurredOn: chinaDateOnly(effectiveCorrection.correctedPaidAt),
          amountCents: effectiveCashDeltaCents > 0n ? effectiveCashDeltaCents : -effectiveCashDeltaCents,
          actorUserId,
          actorRoles: ["finance_director"],
          originalBalanceRegistrationId: funding.balanceRegistrationId
        });
        fundRegistrationId = result.registrationId;
      }

      const effectiveCashReductionCents = reversedOutboundLoanOffset
        ? effectiveCashDeltaCents < 0n
          ? -effectiveCashDeltaCents
          : 0n
        : correction.amountDeltaCents < 0n
          ? -correction.amountDeltaCents
          : 0n;

      const linkedLiabilityReduction =
        effectiveCashReductionCents > 0n
          ? await applyExecutionLinkedLiabilityReduction(tx, {
              executionId: execution.id,
              sourceType: "payment_correction",
              sourceAggregateId: correction.id,
              reductionCents: effectiveCashReductionCents,
              newNetEffectiveCashCents:
                correction.correctedAmountCents > (refunds._sum.amountCents ?? 0n)
                  ? correction.correctedAmountCents - (refunds._sum.amountCents ?? 0n)
                  : 0n,
              reason: correction.correctionReason,
              actorUserId,
              confirmedAt
            })
          : null;

      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: {
          status: "confirmed",
          confirmedByUserId: actorUserId,
          confirmedAt,
          confirmationKey,
          selfReviewReason: selfReviewReason ?? null,
          reviewNote: input.reviewNote?.trim() || null,
          fundRegistrationId
        }
      });
      await tx.paymentRequest.update({
        where: { id: payment.id },
        data: {
          paidAmountCents: nextPaid,
          status: paymentStatusForNetPaid(nextPaid, approvedCents, payment.remainingWithdrawnCents)
        }
      });
      if (settlement && settlementPaid !== null) {
        await tx.settlement.update({
          where: { id: settlement.id },
          data: { paidAmountCents: settlementPaid, status: settlementStatusForNetPaid(settlementPaid, settlement.payableAmountCents) }
        });
      }
      await this.invalidateStaleFinanceArchivePdf(tx, {
        payment: { id: payment.id, code: payment.code, projectId: payment.projectId },
        actorUserId,
        executionId: correction.paymentExecutionId,
        correctionId: correction.id
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.confirm",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code, projectId: payment.projectId, executionId: correction.paymentExecutionId,
          correctionId: correction.id, originalAmountCents: moneyCentsToApi(correction.originalAmountCents),
          correctedAmountCents: moneyCentsToApi(correction.correctedAmountCents),
          amountDeltaCents: moneyCentsToApi(correction.amountDeltaCents),
          openingIncludedNoBalanceChange: isOpeningIncluded,
          netPaidCents: moneyCentsToApi(nextPaid), selfReview, selfReviewReason: selfReviewReason ?? null,
          confirmedByUserId: actorUserId, confirmationKey, fundRegistrationId,
          ...(linkedLiabilityReduction &&
          (linkedLiabilityReduction.projectAdvanceAdjustmentId || linkedLiabilityReduction.proxyPaymentReversalId)
            ? {
                linkedLiabilityReduction: {
                  projectAdvanceAdjustmentId: linkedLiabilityReduction.projectAdvanceAdjustmentId,
                  projectAdvanceAdjustmentCents: moneyCentsToApi(linkedLiabilityReduction.projectAdvanceAdjustmentCents),
                  proxyPaymentReversalId: linkedLiabilityReduction.proxyPaymentReversalId,
                  proxyPaymentReversalCents: moneyCentsToApi(linkedLiabilityReduction.proxyPaymentReversalCents)
                }
              }
            : {}),
          ...(reversedOutboundLoanOffset
            ? {
                reversedOutboundLoanOffset: {
                  offsetId: reversedOutboundLoanOffset.offsetId,
                  code: reversedOutboundLoanOffset.code,
                  counterpartyKey: reversedOutboundLoanOffset.counterpartyKey,
                  cashPaidCents: moneyCentsToApi(reversedOutboundLoanOffset.cashPaidCents),
                  offsetAmountCents: moneyCentsToApi(reversedOutboundLoanOffset.offsetAmountCents),
                  reversedInterEntityEntryIds: reversedOutboundLoanOffset.reversedInterEntityEntryIds
                }
              }
            : {})
        }
      });
      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
  }

  private async invalidateStaleFinanceArchivePdf(
    tx: Prisma.TransactionClient,
    input: {
      payment: { id: string; code: string; projectId: string };
      actorUserId: string;
      executionId: string;
      correctionId: string;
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
        reason: "payment_correction",
        correctionId: input.correctionId,
        executionId: input.executionId,
        pdfDocumentIds,
        archiveRecordIds,
        fileIds
      }
    });
  }

  async reject(correctionId: string, actorUserId: string, input: RejectPaymentCorrectionDto) {
    const rejectionReason = input.rejectionReason?.trim();
    if (!rejectionReason) throw new BadRequestException("请填写驳回原因");
    const rejectionKey = input.idempotencyKey?.trim();
    if (!rejectionKey) throw new BadRequestException("请提供更正驳回幂等键");

    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.requireDirector(tx, actorUserId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.status === "rejected") {
        if (
          correction.rejectionKey !== rejectionKey ||
          correction.rejectionReason !== rejectionReason ||
          correction.rejectedByUserId !== actorUserId
        ) {
          throw new ConflictException("该实付更正已由其他驳回动作完成");
        }
        return this.view(tx, correction, true, actorUserId, actorRoles);
      }
      if (correction.status === "confirmed") {
        throw new ConflictException("该实付更正已确认生效，不能驳回");
      }
      if (correction.status !== "pending_confirm") {
        throw new ConflictException("仅待财务主管确认的实付更正可驳回");
      }

      const [{ rejectedAt }] = await tx.$queryRaw<Array<{ rejectedAt: Date }>>`
        SELECT clock_timestamp() AS "rejectedAt"
      `;
      const payment = await tx.paymentRequest.findUniqueOrThrow({
        where: { id: correction.paymentRequestId },
        select: { id: true, code: true, projectId: true }
      });

      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: {
          status: "rejected",
          rejectedByUserId: actorUserId,
          rejectedAt,
          rejectionReason,
          rejectionKey,
          reviewNote: rejectionReason
        }
      });

      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.reject",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: correction.paymentExecutionId,
          correctionId: correction.id,
          originalAmountCents: moneyCentsToApi(correction.originalAmountCents),
          correctedAmountCents: moneyCentsToApi(correction.correctedAmountCents),
          amountDeltaCents: moneyCentsToApi(correction.amountDeltaCents),
          rejectedByUserId: actorUserId,
          rejectionReason,
          rejectionKey
        }
      });

      if (this.reviewNotifications) {
        const currentRevision = await this.reviewNotifications.currentPendingReviewRevision(
          tx,
          "payment_execution_correction",
          correction.id
        );
        noticeQueued = await this.reviewNotifications.queueReturned(tx, {
          reviewKind: "payment_execution_correction",
          businessId: correction.id,
          revision: currentRevision,
          recipientUserId: correction.requestedByUserId,
          actorUserId
        });
      }

      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async withdraw(correctionId: string, actorUserId: string, input: WithdrawPaymentCorrectionDto = {}) {
    const reason = input.reason?.trim() || null;
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.requireRequestActor(tx, actorUserId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原发起人可以撤回尚未复核的实付更正");
      }
      if (correction.status !== "pending_confirm") {
        throw new ConflictException("该实付更正已复核或状态已变化，无法撤回");
      }
      const payment = await tx.paymentRequest.findUniqueOrThrow({
        where: { id: correction.paymentRequestId },
        select: { id: true, code: true, projectId: true }
      });
      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: { status: "draft" }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.withdraw",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: correction.paymentExecutionId,
          correctionId: correction.id,
          previousStatus: correction.status,
          status: "draft",
          reason
        }
      });
      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
  }

  private async prepareDraftCorrectionPayload(
    tx: Prisma.TransactionClient,
    payment: Prisma.PaymentRequestGetPayload<Record<string, never>>,
    execution: OriginalExecutionEvidence,
    actorUserId: string,
    actorRoles: readonly string[],
    raw: { correctedAmountCents: string; correctedPaidAt: string; correctionReason: string }
  ) {
    const correctedAmountCents = parseMoneyCentsInput(raw.correctedAmountCents, "更正后的金额", "更正后的金额必须大于 0，请填写有效金额（元）");
    if (correctedAmountCents <= 0n) throw new BadRequestException("更正后的实付金额必须大于 0");
    const correctionReason = raw.correctionReason?.trim();
    if (!correctionReason) throw new BadRequestException("请填写更正原因");
    let correctedPaidAt: Date;
    try {
      correctedPaidAt = requiredPastChinaDate(raw.correctedPaidAt, "更正后的付款日期");
    } catch (error) {
      throw new BadRequestException(error instanceof Error ? error.message : "更正后的付款日期不正确");
    }

    const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
    if (funding?.accountKind) {
      await assertPaymentFinancialAccountAuthority(tx, {
        mode: "request_correction",
        accountId: funding.accountId,
        accountKind: funding.accountKind,
        actorUserId,
        actorRoles
      });
    } else if (!funding && !actorRoles.some(role => role === "finance_staff" || role === "finance_director")) {
      throw new ForbiddenException("综合部主管仅限操作公共现金，不能发起公司对公付款的实付更正");
    }

    const current = await this.currentExecutionState(tx, execution);
    const originalPaidAt = chinaDateOnly(current.paidAt);
    if (current.amountCents === correctedAmountCents && originalPaidAt === chinaDateOnly(correctedPaidAt)) {
      throw new BadRequestException("更正后的金额和日期与当前实付相同，无需更正");
    }
    const approvedCents = payment.approvedAmountCents ?? payment.requestedAmountCents;
    const nextPaid = netPaidAfterCorrection(payment.paidAmountCents, current.amountCents, correctedAmountCents);
    const amountDeltaCents = correctionDeltaCents(current.amountCents, correctedAmountCents);
    if (payment.contractId === null || payment.contractVersionId === null) {
      throw new ConflictException("付款更正仅适用于系统内已绑定合同的付款申请");
    }

    const confirmedOffset = await this.loadConfirmedOutboundLoanOffset(tx, execution.id);
    if (amountDeltaCents !== 0n && confirmedOffset && confirmedOffset.cashPaidCents === 0n) {
      throw new ConflictException(
        "全额抵扣对外出借（0元打款）的实付记录不支持直接更正金额，避免冲销抵扣后出现无资金对应的已付金额；如需调整付款日期，请保持金额不变仅更正日期"
      );
    }

    let refundedTotalCents = 0n;
    const refundClient = (tx as unknown as {
      paymentExecutionRefund?: { aggregate?: Prisma.TransactionClient["paymentExecutionRefund"]["aggregate"] };
    }).paymentExecutionRefund;
    if (typeof refundClient?.aggregate === "function") {
      const refunds = await refundClient.aggregate({
        where: { executionType: "payment_execution", paymentExecutionId: execution.id },
        _sum: { amountCents: true }
      });
      refundedTotalCents = refunds._sum.amountCents ?? 0n;
      if (correctedAmountCents < refundedTotalCents) {
        throw new ConflictException("更正后的实付金额不能低于本笔已退款金额");
      }
    }
    let capacity: Array<{ first_refund_day?: Date | null }> = [];
    try {
      capacity = await tx.$queryRaw`
        SELECT first_refund_day FROM public.jg_read_payment_refund_capacity_v1(${payment.id}, ${execution.id})
      `;
    } catch (error) {
      if (error instanceof Error && /payment_(?:refund_date|correction_history)_requires_review/.test(error.message)) {
        throw new ConflictException("历史付款或退款日期待核对，请先核对原始记录");
      }
      throw error;
    }
    if (capacity.length === 1 && capacity[0].first_refund_day && chinaDateOnly(correctedPaidAt) > chinaDateOnly(capacity[0].first_refund_day)) {
      throw new ConflictException("更正后的付款日期不能晚于已收到退款的日期");
    }

    await this.assertCorrectionCapacity(tx, {
      payment: { ...payment, contractId: payment.contractId, contractVersionId: payment.contractVersionId },
      approvedCents,
      currentAmountCents: current.amountCents,
      amountDeltaCents,
      nextPaid,
      lock: false
    });

    const adjustsFundAccount = Boolean(funding && !isOpeningIncludedPaymentTreatment(funding.openingTreatment));
    const effectiveCashDeltaCents =
      amountDeltaCents !== 0n && confirmedOffset
        ? (adjustsFundAccount ? correctedAmountCents - confirmedOffset.cashPaidCents : 0n)
        : (adjustsFundAccount ? amountDeltaCents : 0n);
    if (effectiveCashDeltaCents !== 0n && funding) {
      await assertNoBlockingFundAccountCorrection(tx, {
        accountId: funding.accountId,
        checkCrossConfirmedCorrectionSinceRegistrationId: funding.balanceRegistrationId,
        actionLabel: "实付更正"
      });
      const regClient = (tx as unknown as {
        fundAccountBalanceRegistration?: {
          findFirst?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findFirst"];
          findMany?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findMany"];
        };
        registeredFundPaymentAllocation?: { findMany?: unknown };
        registeredFundTransferLine?: { findMany?: unknown };
        fundAccountSourceBatch?: { findMany?: unknown };
      });
      if (
        typeof regClient.fundAccountBalanceRegistration?.findFirst === "function" &&
        typeof regClient.fundAccountBalanceRegistration?.findMany === "function" &&
        typeof regClient.registeredFundPaymentAllocation?.findMany === "function" &&
        typeof regClient.registeredFundTransferLine?.findMany === "function" &&
        typeof regClient.fundAccountSourceBatch?.findMany === "function"
      ) {
        const currentReg = await regClient.fundAccountBalanceRegistration.findFirst({
          where: { accountId: funding.accountId, status: "confirmed" },
          orderBy: { version: "desc" },
          include: { sources: true }
        });
        if (!currentReg || currentReg.balanceYuan === null) {
          throw new ConflictException("资金账户尚未核对登记余额，不能直接发起金额更正");
        }
        if (currentReg.asOfDate && chinaDateOnly(correctedPaidAt) < currentReg.asOfDate) {
          throw new ConflictException(
            `更正后的付款日期（${chinaDateOnly(correctedPaidAt)}）早于该资金账户最近余额核对日期（${currentReg.asOfDate}），不能直接调动当前实时资金账户余额`
          );
        }
        if (effectiveCashDeltaCents > 0n) {
          const amountYuan = new RegisteredBalanceDecimal(effectiveCashDeltaCents.toString()).div(100);
          const available = await availableRegisteredBalance(tx, currentReg);
          if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
            throw new ConflictException("资金账户可用余额不足，请先核对实际资金");
          }
          const projectEligibleAvailable = computeAvailableProjectDebitYuan(available, payment.projectId);
          if (projectEligibleAvailable.lt(amountYuan)) {
            throw new ConflictException(
              "本项目及公司统筹可用资金来源不足以冲减本次调增更正（严禁挪用其他项目专款或公司日常资金），请先核对资金登记"
            );
          }
        }
      }
    }

    if (amountDeltaCents < 0n) {
      const netAfterReduction = correctedAmountCents - refundedTotalCents;
      await planExecutionLinkedLiabilityReduction(tx, {
        executionId: execution.id,
        reductionCents: -amountDeltaCents,
        newNetEffectiveCashCents: netAfterReduction > 0n ? netAfterReduction : 0n
      });
    }

    const correctedDay = chinaDateOnly(correctedPaidAt);
    const fingerprint = this.fingerprint({
      kind: "correction-request", paymentId: payment.id, executionId: execution.id, actorUserId,
      correctedAmountCents: correctedAmountCents.toString(), correctedPaidAt: correctedDay, correctionReason
    });
    const originalSnapshot = {
      entryKind: "original", executionId: execution.id, paymentRequestId: payment.id, projectId: payment.projectId,
      amountCents: moneyCentsToApi(current.amountCents), paidAt: originalPaidAt,
      executedByUserId: execution.executedByUserId, companyEntityIdSnapshot: execution.companyEntityIdSnapshot,
      fundingAccountId: funding?.accountId ?? null, correctionOf: null
    };
    const reversalSnapshot = {
      entryKind: "reversal", executionId: execution.id, paymentRequestId: payment.id,
      amountCents: moneyCentsToApi(current.amountCents), paidAt: originalPaidAt,
      reason: correctionReason, adjusts: "original"
    };
    const correctionSnapshot = {
      entryKind: "correction", executionId: execution.id, paymentRequestId: payment.id,
      amountCents: moneyCentsToApi(correctedAmountCents), paidAt: correctedDay,
      reason: correctionReason, adjusts: "original"
    };
    return {
      correctionReason,
      originalAmountCents: current.amountCents,
      correctedAmountCents,
      amountDeltaCents,
      originalPaidAt: correctionDateColumn(current.paidAt),
      correctedPaidAt: correctionDateColumn(correctedPaidAt),
      originalPaidDay: originalPaidAt,
      correctedPaidDay: correctedDay,
      originalSnapshot,
      reversalSnapshot,
      correctionSnapshot,
      payloadFingerprint: fingerprint
    };
  }

  async updateDraft(correctionId: string, actorUserId: string, input: UpdatePaymentCorrectionDraftDto) {
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.requireRequestActor(tx, actorUserId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原发起人可以编辑实付更正草稿");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("仅草稿状态的实付更正可编辑");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${correction.paymentExecutionId} FOR UPDATE`);
      const payment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: correction.paymentRequestId } });
      const execution = await tx.paymentExecution.findUniqueOrThrow({ where: { id: correction.paymentExecutionId } });
      const prepared = await this.prepareDraftCorrectionPayload(tx, payment, execution, actorUserId, actorRoles, input);
      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: {
          correctionReason: prepared.correctionReason,
          originalAmountCents: prepared.originalAmountCents,
          correctedAmountCents: prepared.correctedAmountCents,
          amountDeltaCents: prepared.amountDeltaCents,
          originalPaidAt: prepared.originalPaidAt,
          correctedPaidAt: prepared.correctedPaidAt,
          originalSnapshot: prepared.originalSnapshot,
          reversalSnapshot: prepared.reversalSnapshot,
          correctionSnapshot: prepared.correctionSnapshot,
          payloadFingerprint: prepared.payloadFingerprint
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.draft.update",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: execution.id,
          correctionId: correction.id,
          originalAmountCents: moneyCentsToApi(prepared.originalAmountCents),
          correctedAmountCents: moneyCentsToApi(prepared.correctedAmountCents),
          amountDeltaCents: moneyCentsToApi(prepared.amountDeltaCents),
          originalPaidAt: prepared.originalPaidDay,
          correctedPaidAt: prepared.correctedPaidDay,
          correctionReason: prepared.correctionReason
        }
      });
      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
  }

  async resubmit(correctionId: string, actorUserId: string, input: ResubmitPaymentCorrectionDto = {}) {
    let noticeQueued = false;
    const result = await withSerializableRetry(this.prisma, async tx => {
      noticeQueued = false;
      const actorRoles = await this.requireRequestActor(tx, actorUserId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原发起人可以重新提交实付更正草稿");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("仅草稿状态的实付更正可重新提交复核");
      }
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecution" WHERE "id" = ${correction.paymentExecutionId} FOR UPDATE`);
      const open = await tx.paymentExecutionCorrection.findFirst({
        where: { paymentExecutionId: correction.paymentExecutionId, status: "pending_confirm" }
      });
      if (open && open.id !== correction.id) {
        throw new ConflictException("该实付已有其他待财务主管确认的更正，请先处理");
      }
      const payment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: correction.paymentRequestId } });
      const execution = await tx.paymentExecution.findUniqueOrThrow({ where: { id: correction.paymentExecutionId } });
      const prepared = await this.prepareDraftCorrectionPayload(tx, payment, execution, actorUserId, actorRoles, {
        correctedAmountCents: input.correctedAmountCents ?? moneyCentsToApi(correction.correctedAmountCents),
        correctedPaidAt: input.correctedPaidAt ?? chinaDateOnly(correction.correctedPaidAt),
        correctionReason: input.correctionReason ?? correction.correctionReason
      });
      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: {
          status: "pending_confirm",
          correctionReason: prepared.correctionReason,
          originalAmountCents: prepared.originalAmountCents,
          correctedAmountCents: prepared.correctedAmountCents,
          amountDeltaCents: prepared.amountDeltaCents,
          originalPaidAt: prepared.originalPaidAt,
          correctedPaidAt: prepared.correctedPaidAt,
          originalSnapshot: prepared.originalSnapshot,
          reversalSnapshot: prepared.reversalSnapshot,
          correctionSnapshot: prepared.correctionSnapshot,
          payloadFingerprint: prepared.payloadFingerprint
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.resubmit",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: execution.id,
          correctionId: correction.id,
          originalAmountCents: moneyCentsToApi(prepared.originalAmountCents),
          correctedAmountCents: moneyCentsToApi(prepared.correctedAmountCents),
          amountDeltaCents: moneyCentsToApi(prepared.amountDeltaCents),
          originalPaidAt: prepared.originalPaidDay,
          correctedPaidAt: prepared.correctedPaidDay,
          correctionReason: prepared.correctionReason
        }
      });
      if (this.reviewNotifications) {
        const nextRevision = await this.reviewNotifications.nextPendingReviewRevision(
          tx,
          "payment_execution_correction",
          correction.id
        );
        noticeQueued = await this.reviewNotifications.queuePendingReview(tx, {
          reviewKind: "payment_execution_correction",
          businessId: correction.id,
          revision: nextRevision,
          actorUserId
        });
      }
      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
    if (noticeQueued) void this.reviewNotifications?.afterCommit();
    return result;
  }

  async abandon(correctionId: string, actorUserId: string, input: AbandonPaymentCorrectionDto = {}) {
    const reason = input.reason?.trim() || null;
    return withSerializableRetry(this.prisma, async tx => {
      const actorRoles = await this.requireRequestActor(tx, actorUserId);
      await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "PaymentExecutionCorrection" WHERE "id" = ${correctionId} FOR UPDATE`);
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      if (correction.requestedByUserId !== actorUserId) {
        throw new ForbiddenException("仅原发起人可以放弃实付更正草稿");
      }
      if (correction.status !== "draft") {
        throw new ConflictException("仅草稿状态的实付更正可放弃");
      }
      const payment = await tx.paymentRequest.findUniqueOrThrow({
        where: { id: correction.paymentRequestId },
        select: { id: true, code: true, projectId: true }
      });
      const updated = await tx.paymentExecutionCorrection.update({
        where: { id: correction.id },
        data: {
          status: "abandoned",
          reviewNote: reason
        }
      });
      await this.audit.record(tx, {
        actorUserId,
        action: "payment.execution.correction.abandon",
        businessType: "payment_request",
        businessId: payment.id,
        metadata: {
          code: payment.code,
          projectId: payment.projectId,
          executionId: correction.paymentExecutionId,
          correctionId: correction.id,
          previousStatus: correction.status,
          status: "abandoned",
          reason
        }
      });
      return this.view(tx, updated, false, actorUserId, actorRoles);
    }, { timeout: 15_000 });
  }

  async listPendingForDirector(actorUserId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      await this.requireDirector(tx, actorUserId);
      const rows = await tx.paymentExecutionCorrection.findMany({
        where: { status: "pending_confirm" },
        orderBy: { createdAt: "asc" }
      });
      if (!rows.length) return { items: [] };

      const paymentIds = [...new Set(rows.map(row => row.paymentRequestId))];
      const executionIds = [...new Set(rows.map(row => row.paymentExecutionId))];
      const projectIds = [...new Set(rows.map(row => row.projectId))];

      const [payments, executions, projects] = await Promise.all([
        tx.paymentRequest.findMany({
          where: { id: { in: paymentIds } },
          select: { id: true, code: true, contractId: true, paymentMatter: true }
        }),
        tx.paymentExecution.findMany({
          where: { id: { in: executionIds } },
          select: { id: true, paymentRequestId: true, amountCents: true, paidAt: true, executedByUserId: true, companyEntityIdSnapshot: true }
        }),
        typeof tx.project?.findMany === "function"
          ? tx.project.findMany({ where: { id: { in: projectIds } }, select: { id: true, name: true } })
          : Promise.resolve([])
      ]);

      const contractIds = [...new Set(payments.map(p => p.contractId).filter((id): id is string => Boolean(id)))];
      const contracts = contractIds.length && typeof tx.contract?.findMany === "function"
        ? await tx.contract.findMany({ where: { id: { in: contractIds } }, select: { id: true, counterparty: true } })
        : [];

      const paymentById = new Map(payments.map(p => [p.id, p]));
      const executionById = new Map(executions.map(e => [e.id, e]));
      const projectNameById = new Map(projects.map(p => [p.id, p.name]));
      const contractCounterpartyById = new Map(contracts.map(c => [c.id, c.counterparty]));

      const userNames = await this.loadUserNames(tx, [
        ...rows.map(r => r.requestedByUserId),
        ...executions.map(e => e.executedByUserId)
      ]);

      const items = await Promise.all(rows.map(async row => {
        const payment = paymentById.get(row.paymentRequestId);
        const execution = executionById.get(row.paymentExecutionId);
        const funding = execution ? await readPaymentExecutionFundingAccount(tx, execution.id) : null;
        const confirmedOffset = execution ? await this.loadConfirmedOutboundLoanOffset(tx, execution.id) : null;
        const effectiveRow = execution
          ? await this.normalizedCorrection(tx, row, execution, funding?.accountId ?? null)
          : row;
        const requiresSelfReview =
          row.requestedByUserId === actorUserId || execution?.executedByUserId === actorUserId;
        return {
          correctionId: row.id,
          paymentId: row.paymentRequestId,
          code: payment?.code ?? "付款单",
          projectId: row.projectId,
          projectName: projectNameById.get(row.projectId) ?? "所属项目",
          counterpartyName: payment?.contractId ? (contractCounterpartyById.get(payment.contractId) ?? null) : null,
          paymentMatter: payment?.paymentMatter ?? null,
          executionId: row.paymentExecutionId,
          status: row.status,
          originalAmountCents: moneyCentsToApi(row.originalAmountCents),
          correctedAmountCents: moneyCentsToApi(row.correctedAmountCents),
          amountDeltaCents: moneyCentsToApi(row.amountDeltaCents),
          originalPaidAt: chinaDateOnly(effectiveRow.originalPaidAt),
          correctedPaidAt: chinaDateOnly(effectiveRow.correctedPaidAt),
          correctionReason: row.correctionReason,
          requestedByUserId: row.requestedByUserId,
          requestedByName: userNames.get(row.requestedByUserId) ?? "经办人",
          executedByUserId: execution?.executedByUserId ?? null,
          executedByName: execution?.executedByUserId ? (userNames.get(execution.executedByUserId) ?? "原登记人") : null,
          requiresSelfReview,
          fundingAccountId: funding?.accountId ?? null,
          fundingAccountName: funding?.accountName ?? null,
          fundingAccountKind: funding?.accountKind ?? null,
          openingTreatment: funding?.openingTreatment ?? null,
          hasOutboundLoanOffset: Boolean(confirmedOffset),
          createdAt: row.createdAt.toISOString(),
          targetPath: `/付款管理/${encodeURIComponent(row.paymentRequestId)}?tab=execution&correctionId=${encodeURIComponent(row.id)}`
        };
      }));

      return { items };
    });
  }

  private async assertCanReadPaymentCorrection(
    tx: Prisma.TransactionClient,
    payment: { id: string; projectId: string },
    actorUserId: string
  ) {
    const actor = await tx.user.findUnique({
      where: { id: actorUserId },
      select: { isActive: true }
    });
    if (!actor?.isActive) {
      throw new ForbiddenException("当前账号已停用或不可用，无权查看实付更正记录");
    }
    const roleScopes = await this.visibility.effectiveRoleScopesInTransaction(
      tx,
      actorUserId,
      payment.projectId
    );
    if (roleScopes.globalRoleKeys.includes("super_admin")) {
      throw new ForbiddenException("系统管理员账号不可查看业务付款实付更正记录");
    }
    const visibleProjectIds = await this.visibility.businessProjectIdsInTransaction(
      tx,
      actorUserId
    );
    if (!visibleProjectIds.includes(payment.projectId)) {
      throw new ForbiddenException("当前账号无权查看该项目的付款实付更正记录");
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
      throw new ForbiddenException("当前账号无权查看该付款申请的实付更正记录");
    }
    return roleScopes.globalRoleKeys;
  }

  async read(correctionId: string, actorUserId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const correction = await tx.paymentExecutionCorrection.findUnique({ where: { id: correctionId } });
      if (!correction) throw new NotFoundException("实付更正记录不存在，请刷新后重试");
      const payment = await tx.paymentRequest.findUnique({
        where: { id: correction.paymentRequestId },
        select: { id: true, projectId: true }
      });
      if (!payment) throw new NotFoundException("付款申请不存在，请刷新付款详情");
      const viewerGlobalRoles = await this.assertCanReadPaymentCorrection(tx, payment, actorUserId);
      return this.view(tx, correction, false, actorUserId, viewerGlobalRoles);
    });
  }

  async listForPayment(paymentId: string, actorUserId: string) {
    return runReadOnlyTransaction(this.prisma, async tx => {
      const payment = await tx.paymentRequest.findFirst({ where: { OR: [{ id: paymentId }, { code: paymentId }] } });
      if (!payment) throw new NotFoundException("付款申请不存在，请刷新付款详情");
      const viewerGlobalRoles = await this.assertCanReadPaymentCorrection(tx, payment, actorUserId);
      const rows = await tx.paymentExecutionCorrection.findMany({ where: { paymentRequestId: payment.id }, orderBy: { createdAt: "desc" } });
      return {
        paymentId: payment.id,
        items: await Promise.all(rows.map(row => this.view(tx, row, false, actorUserId, viewerGlobalRoles)))
      };
    });
  }

  private async view(
    tx: Prisma.TransactionClient,
    correction: Prisma.PaymentExecutionCorrectionGetPayload<Record<string, never>>,
    idempotent: boolean,
    viewerUserId?: string,
    viewerGlobalRoles?: readonly string[]
  ) {
    const execution = await tx.paymentExecution.findUniqueOrThrow({ where: { id: correction.paymentExecutionId } });
    const funding = await readPaymentExecutionFundingAccount(tx, execution.id);
    const effectiveCorrection = await this.normalizedCorrection(tx, correction, execution, funding?.accountId ?? null);
    const payment = await tx.paymentRequest.findUniqueOrThrow({ where: { id: correction.paymentRequestId }, select: { paidAmountCents: true, status: true, code: true } });
    const userNames = await this.loadUserNames(tx, [
      correction.requestedByUserId,
      correction.confirmedByUserId,
      correction.rejectedByUserId,
      execution.executedByUserId
    ]);
    const resolvedRoles = viewerGlobalRoles ?? (viewerUserId ? await this.roleKeysOrEmpty(tx, viewerUserId) : []);
    const isDirector = resolvedRoles.includes("finance_director");
    const isPending = correction.status === "pending_confirm";
    const isDraft = correction.status === "draft";
    const isRequester = Boolean(viewerUserId && correction.requestedByUserId === viewerUserId);
    const canOperateRequest = resolvedRoles.some(role => (REQUEST_ROLES as readonly string[]).includes(role));
    const requiresSelfReview = Boolean(
      viewerUserId &&
      (correction.requestedByUserId === viewerUserId || execution.executedByUserId === viewerUserId)
    );
    return {
      correctionId: correction.id,
      paymentId: correction.paymentRequestId,
      code: payment.code,
      executionId: correction.paymentExecutionId,
      status: correction.status,
      originalAmountCents: moneyCentsToApi(correction.originalAmountCents),
      correctedAmountCents: moneyCentsToApi(correction.correctedAmountCents),
      amountDeltaCents: moneyCentsToApi(correction.amountDeltaCents),
      originalPaidAt: chinaDateOnly(effectiveCorrection.originalPaidAt),
      correctedPaidAt: chinaDateOnly(effectiveCorrection.correctedPaidAt),
      correctionReason: correction.correctionReason,
      selfReviewReason: correction.selfReviewReason,
      reviewNote: correction.reviewNote,
      originalSnapshot: correction.originalSnapshot,
      reversalSnapshot: correction.reversalSnapshot,
      correctionSnapshot: correction.correctionSnapshot,
      requestedByUserId: correction.requestedByUserId,
      requestedByName: userNames.get(correction.requestedByUserId) ?? null,
      executedByUserId: execution.executedByUserId,
      executedByName: userNames.get(execution.executedByUserId) ?? null,
      confirmedByUserId: correction.confirmedByUserId,
      confirmedByName: correction.confirmedByUserId ? (userNames.get(correction.confirmedByUserId) ?? null) : null,
      confirmedAt: correction.confirmedAt?.toISOString() ?? null,
      rejectedByUserId: correction.rejectedByUserId ?? null,
      rejectedByName: correction.rejectedByUserId ? (userNames.get(correction.rejectedByUserId) ?? null) : null,
      rejectedAt: correction.rejectedAt?.toISOString() ?? null,
      rejectionReason: correction.rejectionReason ?? null,
      fundingAccountId: funding?.accountId ?? null,
      fundingAccountName: funding?.accountName ?? null,
      fundingAccountKind: funding?.accountKind ?? null,
      openingTreatment: funding?.openingTreatment ?? null,
      requiresSelfReview,
      canConfirm: isPending && isDirector,
      canReject: isPending && isDirector,
      canWithdraw: isPending && isRequester && canOperateRequest,
      canEditDraft: isDraft && isRequester && canOperateRequest,
      canResubmit: isDraft && isRequester && canOperateRequest,
      canAbandon: isDraft && isRequester && canOperateRequest,
      fundRegistrationId: correction.fundRegistrationId,
      netPaidCents: moneyCentsToApi(payment.paidAmountCents),
      paymentStatus: payment.status,
      createdAt: correction.createdAt.toISOString(),
      idempotent
    };
  }

  private async assertCorrectionCapacity(
    tx: Prisma.TransactionClient,
    input: {
      payment: {
        id: string;
        projectId: string;
        contractId: string;
        contractVersionId: string;
        settlementId: string | null;
        signedSettlementId?: string | null;
        sourceType?: string;
        contractDueBasis?: string | null;
        status: string;
        requestedAmountCents: bigint;
        approvedAmountCents: bigint | null;
        paidAmountCents: bigint;
        remainingWithdrawnCents?: bigint | null;
      };
      approvedCents: bigint;
      currentAmountCents: bigint;
      amountDeltaCents: bigint;
      nextPaid: bigint;
      lock: boolean;
    }
  ): Promise<{
    settlement: { id: string; payableAmountCents: bigint; paidAmountCents: bigint } | null;
    settlementPaid: bigint | null;
  }> {
    const { payment, approvedCents, currentAmountCents, amountDeltaCents, nextPaid, lock } = input;
    if (nextPaid < 0n) {
      throw new BadRequestException("更正后净已付不能为负数");
    }

    const remainingWithdrawnCents = payment.remainingWithdrawnCents ?? 0n;
    const effectiveApprovedCents = effectiveApprovedPayableCents(
      approvedCents,
      remainingWithdrawnCents
    );
    if (nextPaid > effectiveApprovedCents) {
      const maxExecution = effectiveApprovedCents - payment.paidAmountCents + currentAmountCents;
      const safeMax = maxExecution > 0n ? maxExecution : 0n;
      if (remainingWithdrawnCents > 0n) {
        throw new BadRequestException(
          `原付款申请已撤回未付余款，更正后实付不得超过可实付上限，当前最多可更正为 ${this.formatYuan(safeMax)} 元`
        );
      }
      throw new BadRequestException(
        `更正后实付超过付款申请批复金额，当前最多可更正为 ${this.formatYuan(safeMax)} 元`
      );
    }

    if (amountDeltaCents > 0n) {
      if (payment.sourceType === "signed_settlement" && payment.signedSettlementId) {
        const signedSettlementClient = (tx as unknown as {
          signedContractSettlement?: { findMany?: unknown };
        }).signedContractSettlement;
        if (typeof signedSettlementClient?.findMany === "function") {
          if (lock) {
            await lockContractPaymentCapacityRows(tx, payment.contractId);
          }
          const basis = await loadSignedSettlementPaymentBasis(tx, payment.contractId, { lock });
          if (basis.suspended) {
            throw new ConflictException(
              "合同已签结算累计可付金额不足，相关未付申请已暂停；暂不能调高实付金额"
            );
          }
          const currentOutstanding = paymentRequestOutstandingCents(payment);
          const availableCents = basis.rawRemainingCents + currentOutstanding;
          if (amountDeltaCents > availableCents) {
            const maxExecution = currentAmountCents + (availableCents > 0n ? availableCents : 0n);
            throw new BadRequestException(
              `更正后超过合同已签结算累计可付金额，当前最多可更正为 ${this.formatYuan(maxExecution)} 元`
            );
          }
        }
      }

      if (payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS) {
        await assertTextAgreementCapacity(tx, payment, nextPaid);
      }

      if (payment.sourceType === "contract_advance") {
        await assertContractAdvanceCapacityForExistingPayment(tx, payment, nextPaid, {
          lock,
          errorPrefix: "更正后超过有效合同可付总额",
          actionVerb: "更正为"
        });
      }
    }

    let settlement: { id: string; payableAmountCents: bigint; paidAmountCents: bigint } | null = null;
    if (payment.settlementId) {
      if (lock) {
        await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "Settlement" WHERE "id" = ${payment.settlementId} FOR UPDATE`);
      }
      const row = await tx.settlement.findUnique({
        where: { id: payment.settlementId },
        select: { id: true, payableAmountCents: true, paidAmountCents: true }
      });
      if (row) settlement = row;
    }

    let settlementPaid: bigint | null = null;
    if (settlement) {
      settlementPaid = settlement.paidAmountCents + amountDeltaCents;
      if (settlementPaid < 0n) {
        throw new BadRequestException("更正后结算净已付不能为负数");
      }
      if (amountDeltaCents > 0n) {
        const proxyPaidCents = await sumProjectProxyPaymentCents(tx, settlement.id);
        const contractDueAllocatedCents = await sumContractDueAllocatedCentsForSettlement(tx, settlement.id);
        const maxSettlementPaidCents =
          settlement.payableAmountCents - proxyPaidCents - contractDueAllocatedCents;
        if (settlementPaid > maxSettlementPaidCents) {
          const maxDelta = maxSettlementPaidCents - settlement.paidAmountCents;
          const maxExecution = currentAmountCents + (maxDelta > 0n ? maxDelta : 0n);
          throw new BadRequestException(
            `更正后实付超过结算剩余可付金额，当前最多可更正为 ${this.formatYuan(maxExecution > 0n ? maxExecution : 0n)} 元`
          );
        }
      }
    }

    return { settlement, settlementPaid };
  }

  private formatYuan(cents: bigint) {
    const negative = cents < 0n;
    const absolute = negative ? -cents : cents;
    return `${negative ? "-" : ""}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
  }
}
