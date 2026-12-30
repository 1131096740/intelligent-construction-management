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

export function isOpeningIncludedPaymentTreatment(value: string | null | undefined): boolean {
  return value === "included" || value === "included_in_opening";
}

export function isEligibleProjectDebitSource(
  source: { projectStatus: string; projectId: string | null },
  projectId: string
): boolean {
  if (source.projectStatus === "project") {
    return source.projectId === projectId;
  }
  return source.projectStatus === "pending";
}

export function computeAvailableProjectDebitYuan(
  available: Awaited<ReturnType<typeof availableRegisteredBalance>>,
  projectId: string
): Prisma.Decimal {
  let total = new RegisteredBalanceDecimal(0);
  for (const source of available.sources) {
    if (!isEligibleProjectDebitSource(source, projectId)) continue;
    const blocked =
      available.pendingAllocations.some(allocation => allocation.candidateSourceIds.includes(source.id)) ||
      available.heldTransferAllocations.some(
        hold =>
          hold.candidateSourceIds.length !== 1 &&
          (hold.candidateSourceIds.length === 0 || hold.candidateSourceIds.includes(source.id))
      );
    if (blocked || source.amountYuan.lte(0)) continue;
    total = total.plus(source.amountYuan);
  }
  return total;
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
  if (
    input.kind === "payment_correction" &&
    typeof (tx as unknown as { registeredPaymentFunding?: { findUnique?: unknown } }).registeredPaymentFunding?.findUnique === "function"
  ) {
    const originalFunding = await readPaymentExecutionFundingAccount(tx, input.executionId);
    if (originalFunding && isOpeningIncludedPaymentTreatment(originalFunding.openingTreatment)) {
      throw new ConflictException(
        "原实付已含在期初余额内（未扣减实时账户余额），更正金额时严禁调动当前实时资金账户余额"
      );
    }
  }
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
  if (current.asOfDate && input.occurredOn < current.asOfDate) {
    if (input.kind === "payment_refund") {
      throw new ConflictException(
        `退款到账日期（${input.occurredOn}）早于该资金账户最近余额核对日期（${current.asOfDate}），该笔退款应已包含在当前核对余额内，不能重复计入实时余额`
      );
    }
    throw new ConflictException(
      `更正后的付款日期（${input.occurredOn}）早于该资金账户最近余额核对日期（${current.asOfDate}），不能直接调动当前实时资金账户余额`
    );
  }
  const amountYuan = new RegisteredBalanceDecimal(input.amountCents.toString()).div(100);
  const available = await availableRegisteredBalance(tx, current);
  if (input.direction === "debit") {
    if (available.balanceYuan === null || available.balanceYuan.lt(amountYuan)) {
      throw new ConflictException("资金账户可用余额不足，请先核对实际资金");
    }
    const projectEligibleAvailable = computeAvailableProjectDebitYuan(available, input.projectId);
    if (projectEligibleAvailable.lt(amountYuan)) {
      throw new ConflictException(
        "本项目及公司统筹可用资金来源不足以冲减本次调增更正（严禁挪用其他项目专款或公司日常资金），请先核对资金登记"
      );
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
      asOfDate: current.asOfDate,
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
    const availableById = new Map(available.sources.map(source => [source.id, source.amountYuan]));
    // 优先扣减本项目专款，其次扣减待归属统筹资金；严禁扣减其他项目专款或公司日常资金
    const orderedCandidateLines = [
      ...lines.filter(line => line.projectStatus === "project" && line.projectId === input.projectId),
      ...lines.filter(line => line.projectStatus === "pending")
    ];
    for (const line of orderedCandidateLines) {
      if (remaining.lte(0)) break;
      const sourceId = line.previousSourceBatchId!;
      if (available.pendingAllocations.some(allocation => allocation.candidateSourceIds.includes(sourceId)) ||
          available.heldTransferAllocations.some(hold => hold.candidateSourceIds.length !== 1 &&
            (hold.candidateSourceIds.length === 0 || hold.candidateSourceIds.includes(sourceId)))) continue;
      const availableYuan = availableById.get(sourceId);
      if (!availableYuan || availableYuan.lte(0)) continue;
      const take = availableYuan.lt(remaining) ? availableYuan : remaining;
      line.amountYuan = new RegisteredBalanceDecimal(line.amountYuan.toFixed(4)).minus(take);
      remaining = remaining.minus(take);
    }
    if (remaining.gt(0)) {
      throw new ConflictException(
        "本项目及公司统筹可用资金来源不足以冲减本次调增更正（严禁挪用其他项目专款或公司日常资金），请先核对资金登记"
      );
    }
  }
  await tx.fundAccountSourceBatch.createMany({ data: lines });
  return { accountId: account.id, registrationId: registration.id };
}

export interface ExecutionLinkedLiabilityReductionPlan {
  projectAdvanceAdjustment: {
    executionId: string;
    projectId: string;
    creditorCompanyId: string;
    amountCents: bigint;
  } | null;
  proxyPaymentReversal: {
    rootEntryId: string;
    originalDebtorCompanyId: string;
    creditorCompanyId: string;
    approvedPayerCompanyId: string;
    debtorSnapshot: Prisma.InputJsonValue;
    creditorSnapshot: Prisma.InputJsonValue;
    approvedPayerSnapshot: Prisma.InputJsonValue;
    projectId: string | null;
    contractId: string | null;
    contractVersionId: string | null;
    amountCents: bigint;
  } | null;
}

function yuanDecimalToCents(value: Prisma.Decimal | string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const dec = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(value);
  return BigInt(dec.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

/**
 * 核查由某笔合同实付产生的公司垫资（RegisteredPaymentProjectAdvance）与跨公司代付往来
 * （InterEntityRelationshipEntry.entryKind = 'proxy_payment'）在调减更正或退款后是否会产生负余额，
 * 并计算需要安全联动扣减/冲回的金额。
 */
export async function planExecutionLinkedLiabilityReduction(
  tx: Prisma.TransactionClient,
  params: {
    executionId: string;
    reductionCents: bigint;
    newNetEffectiveCashCents: bigint;
  }
): Promise<ExecutionLinkedLiabilityReductionPlan> {
  if (params.reductionCents <= 0n) {
    return { projectAdvanceAdjustment: null, proxyPaymentReversal: null };
  }

  let projectAdvanceAdjustment: ExecutionLinkedLiabilityReductionPlan["projectAdvanceAdjustment"] = null;
  const advanceClient = (tx as unknown as {
    registeredPaymentProjectAdvance?: {
      findUnique?: Prisma.TransactionClient["registeredPaymentProjectAdvance"]["findUnique"];
    };
  }).registeredPaymentProjectAdvance;

  if (typeof advanceClient?.findUnique === "function") {
    const advance = await advanceClient.findUnique({
      where: { executionId: params.executionId }
    });
    if (advance && advance.amountCents > 0n) {
      const adjClient = (tx as unknown as {
        registeredPaymentProjectAdvanceAdjustment?: {
          aggregate?: Prisma.TransactionClient["registeredPaymentProjectAdvanceAdjustment"]["aggregate"];
        };
      }).registeredPaymentProjectAdvanceAdjustment;
      const priorAdjAgg =
        typeof adjClient?.aggregate === "function"
          ? await adjClient.aggregate({
              where: { executionId: advance.executionId },
              _sum: { amountCents: true }
            })
          : null;
      const priorAdjustedCents = priorAdjAgg?._sum?.amountCents ?? 0n;
      const remainingAdvanceCents =
        advance.amountCents > priorAdjustedCents ? advance.amountCents - priorAdjustedCents : 0n;

      const returnAppClient = (tx as unknown as {
        registeredPrincipalReturnApplication?: {
          findMany?: Prisma.TransactionClient["registeredPrincipalReturnApplication"]["findMany"];
        };
      }).registeredPrincipalReturnApplication;
      const returnApps =
        typeof returnAppClient?.findMany === "function"
          ? await returnAppClient.findMany({
              where: {
                sourceKind: "payment_advance",
                sourceId: advance.executionId,
                status: { in: ["pending", "approved", "partially_paid", "paid"] }
              },
              select: { status: true, requestedYuan: true, approvedYuan: true }
            })
          : [];
      let occupiedAdvanceCents = 0n;
      for (const app of returnApps) {
        occupiedAdvanceCents += yuanDecimalToCents(
          app.status === "pending" ? app.requestedYuan : (app.approvedYuan ?? 0)
        );
      }

      if (params.newNetEffectiveCashCents < occupiedAdvanceCents) {
        throw new ConflictException(
          "该笔实付产生的公司垫资已存在在途或已归还的本金归还记录，调减或退款后剩余有效实付低于已占用本金归还额度，请先撤回或处理相关本金归还"
        );
      }

      const reducibleAdvanceCents =
        remainingAdvanceCents > occupiedAdvanceCents
          ? remainingAdvanceCents - occupiedAdvanceCents
          : 0n;
      const minRequiredReduction =
        remainingAdvanceCents > params.newNetEffectiveCashCents
          ? remainingAdvanceCents - params.newNetEffectiveCashCents
          : 0n;
      const targetReduction =
        params.reductionCents < reducibleAdvanceCents ? params.reductionCents : reducibleAdvanceCents;
      const adjustCents =
        targetReduction > minRequiredReduction ? targetReduction : minRequiredReduction;

      if (adjustCents > reducibleAdvanceCents) {
        throw new ConflictException(
          "该笔实付产生的公司垫资剩余可冲减额度不足，调减或退款后会导致垫资待还为负数，请先核对本金归还记录"
        );
      }

      if (adjustCents > 0n) {
        projectAdvanceAdjustment = {
          executionId: advance.executionId,
          projectId: advance.projectId,
          creditorCompanyId: advance.creditorCompanyId,
          amountCents: adjustCents
        };
      }
    }
  }

  let proxyPaymentReversal: ExecutionLinkedLiabilityReductionPlan["proxyPaymentReversal"] = null;
  const interEntityClient = (tx as unknown as {
    interEntityRelationshipEntry?: {
      findFirst?: Prisma.TransactionClient["interEntityRelationshipEntry"]["findFirst"];
      aggregate?: Prisma.TransactionClient["interEntityRelationshipEntry"]["aggregate"];
    };
  }).interEntityRelationshipEntry;

  if (typeof interEntityClient?.findFirst === "function") {
    const rootProxy = await interEntityClient.findFirst({
      where: {
        paymentExecutionId: params.executionId,
        entryKind: "proxy_payment",
        direction: "increase",
        status: "confirmed",
        adjustsEntryId: null
      }
    });
    if (rootProxy && rootProxy.amountCents > 0n) {
      const decreasedAgg =
        typeof interEntityClient.aggregate === "function"
          ? await interEntityClient.aggregate({
              where: {
                adjustsEntryId: rootProxy.id,
                status: "confirmed",
                direction: "decrease"
              },
              _sum: { amountCents: true }
            })
          : null;
      const alreadyDecreasedCents = decreasedAgg?._sum?.amountCents ?? 0n;
      const currentNetProxyCents =
        rootProxy.amountCents > alreadyDecreasedCents
          ? rootProxy.amountCents - alreadyDecreasedCents
          : 0n;

      let reservedOrRepaidTransferCents = 0n;
      const transferClient = (tx as unknown as {
        companyTransfer?: {
          findMany?: Prisma.TransactionClient["companyTransfer"]["findMany"];
        };
        companyTransferEvent?: {
          findMany?: Prisma.TransactionClient["companyTransferEvent"]["findMany"];
        };
      });
      if (typeof transferClient.companyTransfer?.findMany === "function") {
        const activeTransfers = await transferClient.companyTransfer.findMany({
          where: {
            originalInterEntityRelationshipId: rootProxy.id,
            status: { in: ["submitted", "approved", "completed"] }
          },
          select: { id: true, amountCents: true, voidedRemainingAmountCents: true }
        });
        if (activeTransfers.length > 0) {
          const returnedEvents =
            typeof transferClient.companyTransferEvent?.findMany === "function"
              ? await transferClient.companyTransferEvent.findMany({
                  where: {
                    transferId: { in: activeTransfers.map(item => item.id) },
                    kind: "returned"
                  },
                  select: { transferId: true, amountCents: true }
                })
              : [];
          const returnedByTransfer = new Map<string, bigint>();
          for (const ev of returnedEvents) {
            returnedByTransfer.set(
              ev.transferId,
              (returnedByTransfer.get(ev.transferId) ?? 0n) + ev.amountCents
            );
          }
          for (const t of activeTransfers) {
            const ret = returnedByTransfer.get(t.id) ?? 0n;
            const voided = t.voidedRemainingAmountCents ?? 0n;
            const effective = t.amountCents - ret - voided;
            if (effective > 0n) reservedOrRepaidTransferCents += effective;
          }
        }
      }

      const requiredProxyReduction =
        currentNetProxyCents > params.newNetEffectiveCashCents
          ? currentNetProxyCents - params.newNetEffectiveCashCents
          : 0n;
      const unreservedProxyCents =
        currentNetProxyCents > reservedOrRepaidTransferCents
          ? currentNetProxyCents - reservedOrRepaidTransferCents
          : 0n;

      if (requiredProxyReduction > unreservedProxyCents) {
        throw new ConflictException(
          "该笔跨公司代付已存在在途或已完成的公司间归还互转，调减或退款后剩余代付往来低于已归还/占用金额，请先撤回或冲销对应公司互转后再办理"
        );
      }

      if (requiredProxyReduction > 0n) {
        proxyPaymentReversal = {
          rootEntryId: rootProxy.id,
          originalDebtorCompanyId: rootProxy.originalDebtorCompanyId,
          creditorCompanyId: rootProxy.creditorCompanyId,
          approvedPayerCompanyId: rootProxy.approvedPayerCompanyId,
          debtorSnapshot: rootProxy.debtorSnapshot as Prisma.InputJsonValue,
          creditorSnapshot: rootProxy.creditorSnapshot as Prisma.InputJsonValue,
          approvedPayerSnapshot: rootProxy.approvedPayerSnapshot as Prisma.InputJsonValue,
          projectId: rootProxy.projectId,
          contractId: rootProxy.contractId,
          contractVersionId: rootProxy.contractVersionId,
          amountCents: requiredProxyReduction
        };
      }
    }
  }

  return { projectAdvanceAdjustment, proxyPaymentReversal };
}

/**
 * 在实付调减更正确认或退款落账同一事务内，同步写入追加式垫资扣减与跨公司代付冲回记录。
 */
export async function applyExecutionLinkedLiabilityReduction(
  tx: Prisma.TransactionClient,
  params: {
    executionId: string;
    sourceType: "payment_correction" | "payment_refund";
    sourceAggregateId: string;
    reductionCents: bigint;
    newNetEffectiveCashCents: bigint;
    reason: string;
    actorUserId: string;
    confirmedAt: Date;
  }
): Promise<{
  projectAdvanceAdjustmentId: string | null;
  projectAdvanceAdjustmentCents: bigint;
  proxyPaymentReversalId: string | null;
  proxyPaymentReversalCents: bigint;
}> {
  const plan = await planExecutionLinkedLiabilityReduction(tx, {
    executionId: params.executionId,
    reductionCents: params.reductionCents,
    newNetEffectiveCashCents: params.newNetEffectiveCashCents
  });

  let projectAdvanceAdjustmentId: string | null = null;
  let projectAdvanceAdjustmentCents = 0n;
  if (plan.projectAdvanceAdjustment) {
    const adjClient = (tx as unknown as {
      registeredPaymentProjectAdvanceAdjustment?: {
        create?: Prisma.TransactionClient["registeredPaymentProjectAdvanceAdjustment"]["create"];
      };
    }).registeredPaymentProjectAdvanceAdjustment;
    if (typeof adjClient?.create === "function") {
      const id = randomUUID();
      await adjClient.create({
        data: {
          id,
          executionId: plan.projectAdvanceAdjustment.executionId,
          projectId: plan.projectAdvanceAdjustment.projectId,
          creditorCompanyId: plan.projectAdvanceAdjustment.creditorCompanyId,
          sourceType: params.sourceType,
          sourceAggregateId: params.sourceAggregateId,
          amountCents: plan.projectAdvanceAdjustment.amountCents,
          reason: params.reason.trim() || (params.sourceType === "payment_refund" ? "实付退款联动扣减公司垫资" : "实付调减更正联动扣减公司垫资"),
          idempotencyKey: `${params.sourceType}:${params.sourceAggregateId}:project_advance_adjustment`,
          createdByUserId: params.actorUserId
        }
      });
      projectAdvanceAdjustmentId = id;
      projectAdvanceAdjustmentCents = plan.projectAdvanceAdjustment.amountCents;
    }
  }

  let proxyPaymentReversalId: string | null = null;
  let proxyPaymentReversalCents = 0n;
  if (plan.proxyPaymentReversal) {
    const interClient = (tx as unknown as {
      interEntityRelationshipEntry?: {
        create?: Prisma.TransactionClient["interEntityRelationshipEntry"]["create"];
      };
    }).interEntityRelationshipEntry;
    if (typeof interClient?.create === "function") {
      const id = randomUUID();
      const idempotencyKey = `${params.sourceType}:${params.sourceAggregateId}:proxy_payment_reversal`;
      const payloadFingerprint = createHash("sha256")
        .update(
          JSON.stringify({
            kind: "proxy_payment_reversal",
            rootEntryId: plan.proxyPaymentReversal.rootEntryId,
            sourceType: params.sourceType,
            sourceAggregateId: params.sourceAggregateId,
            amountCents: plan.proxyPaymentReversal.amountCents.toString(),
            actorUserId: params.actorUserId
          }),
          "utf8"
        )
        .digest("hex");
      await interClient.create({
        data: {
          id,
          entryKind: "proxy_payment_reversal",
          direction: "decrease",
          status: "confirmed",
          adjustsEntryId: plan.proxyPaymentReversal.rootEntryId,
          paymentExecutionId: null,
          settlementCaseId: null,
          originalDebtorCompanyId: plan.proxyPaymentReversal.originalDebtorCompanyId,
          creditorCompanyId: plan.proxyPaymentReversal.creditorCompanyId,
          approvedPayerCompanyId: plan.proxyPaymentReversal.approvedPayerCompanyId,
          debtorSnapshot: plan.proxyPaymentReversal.debtorSnapshot,
          creditorSnapshot: plan.proxyPaymentReversal.creditorSnapshot,
          approvedPayerSnapshot: plan.proxyPaymentReversal.approvedPayerSnapshot,
          amountCents: plan.proxyPaymentReversal.amountCents,
          currencyCode: "CNY",
          evidenceFileId: null,
          projectId: plan.proxyPaymentReversal.projectId,
          contractId: plan.proxyPaymentReversal.contractId,
          contractVersionId: plan.proxyPaymentReversal.contractVersionId,
          sourceType: params.sourceType,
          sourceAggregateId: params.sourceAggregateId,
          sourceAllocationCount: 1,
          sourceAllocationAmountCents: plan.proxyPaymentReversal.amountCents,
          reason:
            params.reason.trim() ||
            (params.sourceType === "payment_refund"
              ? "实付退款联动冲回跨公司代付往来"
              : "实付调减更正联动冲回跨公司代付往来"),
          idempotencyKey,
          payloadFingerprint,
          createdByUserId: params.actorUserId,
          confirmedByUserId: params.actorUserId,
          confirmedAt: params.confirmedAt
        }
      });
      proxyPaymentReversalId = id;
      proxyPaymentReversalCents = plan.proxyPaymentReversal.amountCents;
    }
  }

  return {
    projectAdvanceAdjustmentId,
    projectAdvanceAdjustmentCents,
    proxyPaymentReversalId,
    proxyPaymentReversalCents
  };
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
