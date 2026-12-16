import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import {
  assertPublicCashCustodian
} from "../fund-account/public-cash-custodian";
import { availableRegisteredBalance, RegisteredBalanceDecimal } from "./registered-payment-funding";

const decimal = Prisma.Decimal.clone({ precision: 50 });

export interface PaymentExecutionFundingInfo {
  accountId: string;
  accountKind: "company" | "public_cash" | null;
  accountName: string | null;
  scopeKey: string | null;
  openingTreatment: string;
  balanceRegistrationId: string;
}

export interface PaymentFinancialFundingInput {
  kind: "payment_refund" | "payment_correction";
  direction: "credit" | "debit";
  accountId: string | null;
  projectId: string;
  executionId: string;
  referenceId: string;
  reason: string;
  occurredOn: string;
  amountCents: bigint;
  actorUserId: string;
  actorRoles: readonly string[];
  /** 原实付关联的资金核对版本 ID；用于实付更正跨已确认余额更正拦截。 */
  originalBalanceRegistrationId?: string | null;
}

/**
 * 实付更正与退款的资金账户岗位边界校验：
 * - request_correction / record_refund：
 *   - 公共现金（public_cash）：仅限现任具名保管人（综合部主管）操作；财务人员不可操作公共现金；
 *   - 对公账户（company）：仅限出纳（finance_staff）或财务主管（finance_director）；会计只读、综合部主管不可操作对公户。
 * - confirm_correction：
 *   - 统一仅限全局财务主管（finance_director）最终复核确认（包括确认综合部主管发起的公共现金实付更正，绝不被保管人校验误拦）。
 */
export async function assertPaymentFinancialAccountAuthority(
  tx: Prisma.TransactionClient,
  params: {
    mode: "request_correction" | "record_refund" | "confirm_correction";
    accountId: string;
    accountKind: "company" | "public_cash";
    actorUserId: string;
    actorRoles: readonly string[];
  }
): Promise<void> {
  const { mode, accountId, accountKind, actorUserId, actorRoles } = params;
  if (mode === "confirm_correction") {
    if (!actorRoles.includes("finance_director")) {
      throw new ForbiddenException("只有当前财务主管可以确认实付更正");
    }
    return;
  }

  const actionLabel = mode === "record_refund" ? "登记实际退款" : "发起实付更正";
  if (accountKind === "public_cash") {
    if (!actorRoles.includes("comprehensive_director")) {
      throw new ForbiddenException(
        `公共现金账户的${actionLabel}仅限现任公共现金保管人（综合部主管）办理，财务人员不可直接操作公共现金`
      );
    }
    await assertPublicCashCustodian(tx, accountId, actorUserId);
    return;
  }

  if (actorRoles.includes("finance_staff") || actorRoles.includes("finance_director")) {
    return;
  }
  if (actorRoles.includes("finance_accountant")) {
    throw new ForbiddenException(`会计岗位仅限只读查账，不能${actionLabel}`);
  }
  if (actorRoles.includes("comprehensive_director")) {
    throw new ForbiddenException(
      `综合部主管仅限操作公共现金，不能办理公司对公账户的${actionLabel}`
    );
  }
  throw new ForbiddenException(`只有当前出纳或财务主管可以办理公司对公账户的${actionLabel}`);
}

/**
 * 检查目标资金账户是否存在阻断性余额更正：
 * 1. 存在待财务主管复核的余额更正（kind='correction', status='pending_review'）时，
 *    同时拦截实付更正与退款入账；
 * 2. 当传入 `checkCrossConfirmedCorrectionSinceRegistrationId`（仅非期初实付金额更正）时，
 *    按 `balanceRegistrationId` 对应 `version` 检查后续是否已有已确认余额更正（kind='correction', status='confirmed'），
 *    有则硬拦截，防止跨人工盘点定锚后重复调账。
 */
export async function assertNoBlockingFundAccountCorrection(
  tx: Prisma.TransactionClient,
  params: {
    accountId: string;
    checkCrossConfirmedCorrectionSinceRegistrationId?: string | null;
    actionLabel: string;
  }
): Promise<{
  blockedByPendingReview: boolean;
  blockedByCrossCorrection: boolean;
  blockedReason: string | null;
}> {
  const result = await inspectBlockingFundAccountCorrection(tx, params);
  if (result.blockedReason) {
    throw new ConflictException(result.blockedReason);
  }
  return result;
}

export async function inspectBlockingFundAccountCorrection(
  tx: Prisma.TransactionClient,
  params: {
    accountId: string;
    checkCrossConfirmedCorrectionSinceRegistrationId?: string | null;
    actionLabel: string;
  }
): Promise<{
  blockedByPendingReview: boolean;
  blockedByCrossCorrection: boolean;
  blockedReason: string | null;
}> {
  const regClient = (tx as unknown as {
    fundAccountBalanceRegistration?: {
      findFirst?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findFirst"];
      findUnique?: Prisma.TransactionClient["fundAccountBalanceRegistration"]["findUnique"];
    };
  }).fundAccountBalanceRegistration;
  if (typeof regClient?.findFirst !== "function") {
    return { blockedByPendingReview: false, blockedByCrossCorrection: false, blockedReason: null };
  }

  const pendingReview = await regClient.findFirst({
    where: { accountId: params.accountId, kind: "correction", status: "pending_review" },
    select: { id: true, kind: true, status: true, version: true }
  });
  if (pendingReview && pendingReview.kind === "correction" && pendingReview.status === "pending_review") {
    return {
      blockedByPendingReview: true,
      blockedByCrossCorrection: false,
      blockedReason: `该资金账户存在待财务主管复核的余额更正，请先完成复核或撤回后再办理${params.actionLabel}`
    };
  }

  const originRegId = params.checkCrossConfirmedCorrectionSinceRegistrationId?.trim() || null;
  if (originRegId && typeof regClient.findUnique === "function") {
    const origin = await regClient.findUnique({
      where: { id: originRegId },
      select: { id: true, accountId: true, version: true }
    });
    if (origin && origin.accountId === params.accountId && typeof origin.version === "number") {
      const laterConfirmed = await regClient.findFirst({
        where: {
          accountId: params.accountId,
          kind: "correction",
          status: "confirmed",
          version: { gt: origin.version }
        },
        orderBy: { version: "desc" },
        select: { id: true, kind: true, status: true, version: true, asOfDate: true }
      });
      if (
        laterConfirmed &&
        laterConfirmed.kind === "correction" &&
        laterConfirmed.status === "confirmed" &&
        typeof laterConfirmed.version === "number" &&
        laterConfirmed.version > origin.version
      ) {
        const asOf = laterConfirmed.asOfDate ? `（核对日 ${laterConfirmed.asOfDate}）` : "";
        return {
          blockedByPendingReview: false,
          blockedByCrossCorrection: true,
          blockedReason: `该笔实付登记之后资金账户已完成余额盘点更正${asOf}，不能跨已确认余额更正调整原实付金额；如需调账请先核对资金账户余额`
        };
      }
    }
  }

  return { blockedByPendingReview: false, blockedByCrossCorrection: false, blockedReason: null };
}

/**
 * 退款/更正对“实际收款的公司资金或公共现金”的直接登记。
 * 退款是资金回流（credit）；更正净额下降同样回流，净额上升则补扣（debit）。
 * 只追加已确认登记与来源快照，不修改原付款的登记记录。
 */
export async function appendPaymentFinancialFunding(
  tx: Prisma.TransactionClient,
  input: PaymentFinancialFundingInput
): Promise<{ accountId: string; registrationId: string }> {
  if (input.amountCents <= 0n) throw new BadRequestException("退款或更正的资金金额必须大于 0");
  if (!input.accountId) throw new BadRequestException("请选择实际收款的资金账户");
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(input.occurredOn)) throw new BadRequestException("实际收款日期格式不正确");
  const account = await tx.registeredFundAccount.findUnique({ where: { id: input.accountId }, include: { company: true } });
  if (!account) throw new NotFoundException("实际收款的资金账户不存在，请先核对资金登记");
  if (account.kind === "company" && (!account.company || !account.company.isActive)) {
    throw new ConflictException("实际收款的公司账户已停用，不能登记退款或更正");
  }
  const accountKind: "company" | "public_cash" = account.kind === "public_cash" ? "public_cash" : "company";
  await assertPaymentFinancialAccountAuthority(tx, {
    mode: input.kind === "payment_correction" ? "confirm_correction" : "record_refund",
    accountId: account.id,
    accountKind,
    actorUserId: input.actorUserId,
    actorRoles: input.actorRoles
  });

  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM "RegisteredFundAccount" WHERE "id" = ${account.id} FOR UPDATE`);

  await assertNoBlockingFundAccountCorrection(tx, {
    accountId: account.id,
    checkCrossConfirmedCorrectionSinceRegistrationId:
      input.kind === "payment_correction" ? (input.originalBalanceRegistrationId ?? null) : null,
    actionLabel: input.kind === "payment_correction" ? "实付更正" : "退款登记"
  });

  const current = await tx.fundAccountBalanceRegistration.findFirst({
    where: { accountId: account.id, status: "confirmed" },
    orderBy: { version: "desc" },
    include: { sources: true }
  });
  if (!current || current.balanceYuan === null) {
    throw new ConflictException("资金账户尚未核对登记余额，不能直接登记退款或更正");
  }
  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  const available = await availableRegisteredBalance(tx, current);
  if (input.direction === "debit") {
    if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
      throw new ConflictException("资金账户可用余额不足，请先核对实际资金");
    }
  }
  const balanceYuan = input.direction === "credit"
    ? new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).plus(amountYuan)
    : new RegisteredBalanceDecimal(current.balanceYuan.toFixed(4)).minus(amountYuan);
  if (balanceYuan.lt(0)) throw new ConflictException("更正后资金账户余额不能为负数");

  const touched = await tx.registeredFundAccount.updateMany({
    where: { id: account.id, writeRevision: account.writeRevision },
    data: { writeRevision: account.writeRevision + 1 }
  });
  if (touched.count !== 1) throw new ConflictException("资金登记已变化，请刷新后重试");

  const latest = await tx.fundAccountBalanceRegistration.findFirstOrThrow({
    where: { accountId: account.id },
    orderBy: { version: "desc" }
  });
  const label = input.kind === "payment_refund" ? "退款回补" : "付款更正回补";
  const fingerprint = createHash("sha256").update(JSON.stringify({
    kind: input.kind, direction: input.direction, accountId: account.id, executionId: input.executionId,
    referenceId: input.referenceId, amountCents: input.amountCents.toString(), occurredOn: input.occurredOn,
    actorUserId: input.actorUserId
  }), "utf8").digest("hex");
  const registration = await tx.fundAccountBalanceRegistration.create({
    data: {
      id: randomUUID(),
      kind: input.kind,
      status: "confirmed",
      accountId: account.id,
      previousRegistrationId: current.id,
      version: latest.version + 1,
      balanceYuan,
      coveredExecutionIds: current.coveredExecutionIds,
      asOfDate: input.occurredOn,
      evidenceReference: `${input.kind}:${input.referenceId}`,
      reconciliationNote: input.kind === "payment_refund" ? "按原实付关联登记实际收到的退款" : "按财务更正确认结果重算实际付款资金",
      reason: input.reason,
      idempotencyKey: `${input.kind}:${input.referenceId}`,
      payloadFingerprint: fingerprint,
      createdByUserId: input.actorUserId,
      confirmedByUserId: input.actorUserId,
      confirmedAt: new Date()
    }
  });

  const lines: Array<{
    registrationId: string;
    lineNo: number;
    previousSourceBatchId: string | null;
    sourceStatus: string;
    sourceName: string | null;
    projectStatus: string;
    projectId: string | null;
    amountYuan: Prisma.Decimal;
  }> = current.sources.map(source => ({
    registrationId: registration.id,
    lineNo: source.lineNo,
    previousSourceBatchId: source.id,
    sourceStatus: source.sourceStatus,
    sourceName: source.sourceName,
    projectStatus: source.projectStatus,
    projectId: source.projectId,
    amountYuan: source.amountYuan
  }));
  if (input.direction === "credit") {
    lines.push({
      registrationId: registration.id,
      lineNo: Math.max(0, ...current.sources.map(source => source.lineNo)) + 1,
      previousSourceBatchId: null,
      sourceStatus: "known",
      sourceName: label,
      projectStatus: "project",
      projectId: input.projectId,
      amountYuan
    });
  } else {
    let remaining = amountYuan;
    for (const line of lines) {
      if (remaining.lte(0)) break;
      const sourceId = line.previousSourceBatchId!;
      if (available.pendingAllocations.some(allocation => allocation.candidateSourceIds.includes(sourceId)) ||
          available.heldTransferAllocations.some(hold => hold.candidateSourceIds.length !== 1 &&
            (hold.candidateSourceIds.length === 0 || hold.candidateSourceIds.includes(sourceId)))) continue;
      const availableYuan = available.sources.find(source => source.id === sourceId)!.amountYuan;
      if (availableYuan.lte(0)) continue;
      const take = availableYuan.lt(remaining) ? availableYuan : remaining;
      line.amountYuan = new RegisteredBalanceDecimal(line.amountYuan.toFixed(4)).minus(take);
      remaining = remaining.minus(take);
    }
    if (remaining.gt(0)) throw new ConflictException("资金来源不足以冲减本次更正，请先核对资金登记");
  }
  await tx.fundAccountSourceBatch.createMany({ data: lines });
  return { accountId: account.id, registrationId: registration.id };
}

/** 供服务读取原实付关联的登记资金账户与期初口径；旧实付没有登记资金时返回 null。 */
export async function readPaymentExecutionFundingAccount(
  tx: Prisma.TransactionClient,
  executionId: string
): Promise<PaymentExecutionFundingInfo | null> {
  const funding = await tx.registeredPaymentFunding.findUnique({
    where: { executionId },
    select: {
      accountId: true,
      openingTreatment: true,
      balanceRegistrationId: true,
      actualPayerKind: true,
      actualPayerSnapshot: true
    }
  });
  if (!funding) return null;

  let accountKind: "company" | "public_cash" | null =
    funding.actualPayerKind === "public_cash"
      ? "public_cash"
      : funding.actualPayerKind
        ? "company"
        : null;
  let accountName: string | null = null;
  let scopeKey: string | null = null;

  const accountClient = (tx as unknown as {
    registeredFundAccount?: {
      findUnique?: Prisma.TransactionClient["registeredFundAccount"]["findUnique"];
    };
  }).registeredFundAccount;
  if (typeof accountClient?.findUnique === "function") {
    const account = await accountClient.findUnique({
      where: { id: funding.accountId },
      include: { company: { select: { name: true } } }
    });
    if (account) {
      accountKind = account.kind === "public_cash" ? "public_cash" : "company";
      scopeKey = account.scopeKey;
      accountName =
        account.kind === "public_cash"
          ? "公共现金"
          : account.company?.name?.trim() || null;
    }
  }
  if (!accountName && funding.actualPayerSnapshot && typeof funding.actualPayerSnapshot === "object" && !Array.isArray(funding.actualPayerSnapshot)) {
    const snap = funding.actualPayerSnapshot as Record<string, unknown>;
    if (typeof snap.name === "string" && snap.name.trim()) {
      accountName = snap.name.trim();
    } else if (accountKind === "public_cash") {
      accountName = "公共现金";
    }
  }

  return {
    accountId: funding.accountId,
    accountKind,
    accountName,
    scopeKey,
    openingTreatment: funding.openingTreatment ?? "not_included",
    balanceRegistrationId: funding.balanceRegistrationId ?? ""
  };
}

export function paymentOccurredOn(value: Date): string {
  return chinaDateOnly(value);
}

export function moneyToDecimal(cents: bigint): Prisma.Decimal {
  return new decimal(cents.toString()).div(100);
}

void moneyToDecimal;
