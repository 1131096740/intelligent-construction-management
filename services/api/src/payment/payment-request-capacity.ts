import { readTextAgreementContractLimit } from "./payment-text-agreement";
import {
  contractProxyPaid,
  contractProxyPaidForContract
} from "../contract-ledger/contract-proxy-capacity";
import { loadConvertedTemporaryAdvanceForContract } from "../temporary-contract-advance/temporary-contract-advance-capacity";
import { BadRequestException, ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { directPaymentAmountNature } from "@jiangkong/shared-domain";
import { assertTakeoverContinuationAllowed } from "../contract-takeover/contract-takeover-handover";
import { dbMoneyToBigInt, formatMoneyCentsAsYuan, moneyCentsToApi } from "../money/decimal-money";
import {
  CONTRACT_TAKEOVER_BALANCE_SELECT,
  historicalAdvancePaymentBasis,
  type ContractTakeoverBalanceRow,
  toHistoricalContractPaymentBalance
} from "./contract-takeover-balance";
import { loadSettlementPaymentConfirmationFacts } from "./settlement-confirmation-facts";
import {
  loadSignedSettlementPaymentBasis,
  SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND,
  type SignedSettlementPaymentBasis
} from "./signed-settlement-payment-capacity";
import {
  calculateContractDuePaymentCapacityBigInt,
  CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES,
  sumMoneyCents
} from "./settlement-payment-capacity";
import { type PaymentExecutionLockRow, type PaymentRequestDependencies } from "./payment-request-common";

export type AuditWriteClient = Pick<Prisma.TransactionClient, "auditLog">;

export async function assertHistoricalTakeoverPaymentReady(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma" | "takeoverBalances">,
  tx: Prisma.TransactionClient,
  input: {
    contractId: string;
    contractVersionId: string;
    sourceType: "settlement" | "signed_settlement" | "contract_advance" | "contract_due";
    actorUserId?: string;
    actionLabel?: string;
  }
) {
  const actionLabel = input.actionLabel ?? "发起付款申请";
  const takeoverClient = (tx as unknown as {
    contractTakeover?: {
      findUnique?: (args: {
        where: { contractVersionId: string };
        select: {
          id: true;
          takeoverStatus: true;
          takeoverLevel: true;
          historicalBalanceConfirmedAt: true;
        };
      }) => Promise<{
        id: string;
        takeoverStatus: string;
        takeoverLevel?: string | null;
        historicalBalanceConfirmedAt: Date | null;
      } | null>;
    };
  }).contractTakeover;
  const takeover =
    typeof takeoverClient?.findUnique === "function"
      ? await takeoverClient.findUnique({
          where: { contractVersionId: input.contractVersionId },
          select: {
            id: true,
            takeoverStatus: true,
            takeoverLevel: true,
            historicalBalanceConfirmedAt: true
          }
        })
      : null;

  if (takeover) {
    if (takeover.takeoverStatus !== "confirmed") {
      await recordHistoricalTakeoverPaymentBlock(deps, tx, {
        actorUserId: input.actorUserId,
        businessType: "contract_takeover",
        businessId: takeover.id,
        contractId: input.contractId,
        contractVersionId: input.contractVersionId,
        sourceType: input.sourceType,
        reason: "takeover_not_confirmed",
        takeoverStatus: takeover.takeoverStatus
      });
      throw new BadRequestException(`历史合同接管尚未主管确认，不能${actionLabel}`);
    }
    if (!takeover.historicalBalanceConfirmedAt) {
      await recordHistoricalTakeoverPaymentBlock(deps, tx, {
        actorUserId: input.actorUserId,
        businessType: "contract_takeover",
        businessId: takeover.id,
        contractId: input.contractId,
        contractVersionId: input.contractVersionId,
        sourceType: input.sourceType,
        reason: "historical_balance_not_confirmed",
        takeoverStatus: takeover.takeoverStatus
      });
      throw new BadRequestException(`历史余额尚未确认，不能${actionLabel}`);
    }
    // 旧等级不再作为业务门槛；无等级/C 级改由接管分工登记决定今后由谁办理。
    try {
      await assertTakeoverContinuationAllowed(tx, takeover, actionLabel);
    } catch (error) {
      await recordHistoricalTakeoverPaymentBlock(deps, tx, {
        actorUserId: input.actorUserId,
        businessType: "contract_takeover",
        businessId: takeover.id,
        contractId: input.contractId,
        contractVersionId: input.contractVersionId,
        sourceType: input.sourceType,
        reason: "handover_required",
        takeoverStatus: takeover.takeoverStatus
      });
      throw error;
    }
    if (deps.takeoverBalances) {
      try {
        await deps.takeoverBalances.assertNoAbnormalOverpayForContract(
          tx,
          input.contractId,
          actionLabel
        );
      } catch (error) {
        await recordHistoricalTakeoverPaymentBlock(deps, tx, {
          actorUserId: input.actorUserId,
          businessType: "contract_takeover",
          businessId: takeover.id,
          contractId: input.contractId,
          contractVersionId: input.contractVersionId,
          sourceType: input.sourceType,
          reason: "abnormal_overpay_unresolved",
          takeoverStatus: takeover.takeoverStatus
        });
        throw error;
      }
    }
    return;
  }

  const contractClient = (tx as unknown as {
    contract?: {
      findUnique(args: {
        where: { id: string };
        select: { source: true };
      }): Promise<{ source?: string | null } | null>;
    };
  }).contract;
  const contract = contractClient
    ? await contractClient.findUnique({
        where: { id: input.contractId },
        select: { source: true }
      })
    : null;
  if (contract?.source === "historical_takeover") {
    await recordHistoricalTakeoverPaymentBlock(deps, tx, {
      actorUserId: input.actorUserId,
      businessType: "contract",
      businessId: input.contractId,
      contractId: input.contractId,
      contractVersionId: input.contractVersionId,
      sourceType: input.sourceType,
      reason: "takeover_missing"
    });
    throw new BadRequestException(`历史合同接管尚未主管确认，不能${actionLabel}`);
  }
}

async function recordHistoricalTakeoverPaymentBlock(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma">,
  tx: Prisma.TransactionClient,
  input: {
    actorUserId?: string;
    businessType: "contract_takeover" | "contract";
    businessId: string;
    contractId: string;
    contractVersionId: string;
    sourceType: string;
    reason: string;
    takeoverStatus?: string;
  }
) {
  if (!input.actorUserId) {
    return;
  }

  const auditClient = auditClientOutsideFailedTransaction(deps, tx);
  await deps.audit.record(auditClient, {
    actorUserId: input.actorUserId,
    action: "payment.contract_takeover.blocked",
    businessType: input.businessType,
    businessId: input.businessId,
    metadata: {
      contractId: input.contractId,
      contractVersionId: input.contractVersionId,
      sourceType: input.sourceType,
      reason: input.reason,
      takeoverStatus: input.takeoverStatus ?? null
    }
  });
}

function auditClientOutsideFailedTransaction(deps: Pick<PaymentRequestDependencies, "prisma">, tx: Prisma.TransactionClient): AuditWriteClient {
  const rootClient = deps.prisma as unknown as AuditWriteClient | undefined;
  return rootClient?.auditLog ? rootClient : tx;
}

export async function confirmedHistoricalBalanceForContract(
  tx: Prisma.TransactionClient,
  contractId: string
) {
  const takeoverClient = (tx as unknown as {
    contractTakeover?: {
      findFirst?: (args: {
        where: {
          contractId: string;
          takeoverStatus: string;
          historicalBalanceConfirmedAt: { not: null };
        };
        select: typeof CONTRACT_TAKEOVER_BALANCE_SELECT;
      }) => Promise<ContractTakeoverBalanceRow | null>;
    };
  }).contractTakeover;

  if (!takeoverClient?.findFirst) {
    return undefined;
  }

  const takeover = await takeoverClient.findFirst({
    where: {
      contractId,
      takeoverStatus: "confirmed",
      historicalBalanceConfirmedAt: { not: null }
    },
    select: CONTRACT_TAKEOVER_BALANCE_SELECT
  });

  return toHistoricalContractPaymentBalance(takeover);
}

export function assertGenericContractPaymentStage(
  stage: {
    paymentTermsVersionId: string;
    stageType: string;
    basis: string;
    triggerAnchor: string;
    ratioBps: number | null;
    fixedAmountCents: bigint | null;
    dueDays: number;
  } | null,
  paymentTermsVersionId: string
): void {
  if (!stage) {
    throw new BadRequestException("请选择合同已冻结的付款阶段");
  }
  const hasValidRatio =
    stage.ratioBps !== null &&
    Number.isInteger(stage.ratioBps) &&
    stage.ratioBps > 0 &&
    stage.ratioBps <= 10000;
  const hasValidFixedAmount =
    stage.fixedAmountCents !== null && stage.fixedAmountCents > 0n;
  if (
    stage.paymentTermsVersionId !== paymentTermsVersionId ||
    stage.stageType === "advance" ||
    stage.basis !== "contract_amount" ||
    stage.triggerAnchor !== "contract_effective" ||
    hasValidRatio === hasValidFixedAmount ||
    !Number.isSafeInteger(stage.dueDays) ||
    stage.dueDays < 0
  ) {
    throw new BadRequestException("请选择合同已冻结的付款阶段");
  }
}

export async function assertDirectPaymentApplicationCapacity(
  tx: Prisma.TransactionClient,
  contractVersion: {
    id: string;
    contractId: string;
    amountCents: bigint;
    amountLimitType: string;
    effectiveAt: Date | null;
  },
  stage: {
    id: string;
    paymentTermsVersionId: string;
    stageType: string;
    basis: string;
    ratioBps: number | null;
    fixedAmountCents: bigint | null;
    triggerAnchor: string;
    dueDays: number;
    allowsEarlyPayment: boolean;
    allowsInstallments: boolean;
  } | null,
  requestedAmountCents: bigint,
  textAgreementLimit: bigint | null,
  excludedRequestId?: string
): Promise<void> {
  if (stage) await lockContractAdvancePaymentRows(tx, contractVersion.contractId);
  const effectiveAt = contractVersion.effectiveAt;
  if (!effectiveAt) {
    throw new BadRequestException("合同生效日期缺失，不能核算冻结付款阶段");
  }
  const dueAt = stage ? new Date(
    effectiveAt.getTime() + Math.max(stage.dueDays, 0) * 24 * 60 * 60 * 1000
  ) : null;
  const amountNature = directPaymentAmountNature(contractVersion);
  if (stage ? amountNature === "unlimited_total" : textAgreementLimit === null) {
    if (stage && dueAt && dueAt > new Date() && !stage.allowsEarlyPayment) {
      throw new BadRequestException(
        "合同冻结付款阶段尚未到期，不能提前发起付款申请"
      );
    }
    return;
  }
  const contractAmountCents = textAgreementLimit ?? dbMoneyToBigInt(contractVersion.amountCents, "合同金额");
  const occupiedRequests = await tx.paymentRequest.findMany({
    where: {
      contractId: contractVersion.contractId,
      ...(excludedRequestId ? { id: { not: excludedRequestId } } : {}),
      status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
    },
    select: {
      paymentTermsStageId: true,
      status: true,
      requestedAmountCents: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      remainingWithdrawnCents: true
    }
  });
  const requestOccupiedCents = (request: {
    status: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
    paidAmountCents: bigint;
    remainingWithdrawnCents?: bigint | null;
  }) => request.paidAmountCents + paymentRequestOutstandingCents(request);
  const allStageOccupiedCents = occupiedRequests.reduce(
    (total, request) => total + requestOccupiedCents(request),
    0n
  );
  const settlementClient = (tx as unknown as {
    settlement?: {
      findMany?: (args: {
        where: { contractId: string };
        select: { id: true };
      }) => Promise<Array<{ id: string }>>;
    };
  }).settlement;
  const contractSettlementIds =
    typeof settlementClient?.findMany === "function"
      ? (
          await settlementClient.findMany({
            where: { contractId: contractVersion.contractId },
            select: { id: true }
          })
        ).map((row) => row.id)
      : [];
  const [proxyPaidCents, convertedTempAdvanceCents, historicalBalance] = await Promise.all([
    sumProjectProxyPaymentCentsForContract(tx, contractVersion.contractId, contractSettlementIds),
    loadConvertedTemporaryAdvanceForContract(tx, contractVersion.contractId),
    confirmedHistoricalBalanceForContract(tx, contractVersion.contractId)
  ]);
  // 合同总额上限校验不依赖旧结算 payableAmountCents，必须计入全额 historicalAdvancePaidCents（非 NONE 级），
  // 防止旧结算抵扣历史预付后该笔已付真金白银从合同占用中蒸发。
  const historicalAdvanceOutsidePaidCents = historicalBalance
    ? historicalAdvancePaymentBasis({
        takeoverLevel: historicalBalance.takeoverLevel,
        historicalAdvancePaidCents: historicalBalance.advancePaidCents ?? 0n,
        historicalAdvanceDeductedCents: historicalBalance.advanceDeductedCents ?? 0n
      }).paidAdvanceOutsideHistoricalPaidCents
    : 0n;
  const historicalRetentionUnreleasedCents = historicalBalance
    ? (historicalBalance.retentionWithheldCents ?? 0n) -
      (historicalBalance.retentionReleasedCents ?? 0n)
    : 0n;
  const historicalOccupiedCents = historicalBalance
    ? (historicalBalance.paidCents ?? 0n) +
      (historicalBalance.approvalPendingPaymentCents ?? 0n) +
      (historicalBalance.approvedPendingPaymentCents ?? 0n) +
      (historicalBalance.proxyPaidCents ?? 0n) +
      historicalAdvanceOutsidePaidCents +
      (historicalRetentionUnreleasedCents > 0n ? historicalRetentionUnreleasedCents : 0n) +
      (historicalBalance.otherConfirmedOccupancyCents ?? 0n)
    : 0n;
  const contractRemainingCents =
    contractAmountCents -
    allStageOccupiedCents -
    convertedTempAdvanceCents -
    proxyPaidCents -
    historicalOccupiedCents;
  if (!stage) {
    if (requestedAmountCents > contractRemainingCents) {
      throw new BadRequestException(`合同当前可申请金额不足，当前最多可申请 ${formatMoneyCentsAsYuan(
        contractRemainingCents > 0n ? contractRemainingCents : 0n
      )} 元`);
    }
    return;
  }
  const configuredAmountCents = stage.fixedAmountCents !== null
    ? dbMoneyToBigInt(stage.fixedAmountCents, "付款阶段固定金额")
    : (contractAmountCents * BigInt(Math.max(stage.ratioBps ?? 0, 0))) / 10000n;
  const stagePayableCents = (dueAt && dueAt <= new Date()) || stage.allowsEarlyPayment
    ? (configuredAmountCents < contractAmountCents ? configuredAmountCents : contractAmountCents)
    : 0n;
  const occupiedCents = occupiedRequests
    .filter((request) => request.paymentTermsStageId === stage.id)
    .reduce((total, request) => total + requestOccupiedCents(request), 0n);
  const stageRemainingCents = stagePayableCents - occupiedCents;
  const remainingCents = stageRemainingCents < contractRemainingCents
    ? stageRemainingCents
    : contractRemainingCents;
  if (stage.allowsInstallments === false && occupiedCents > 0n) {
    throw new BadRequestException("该付款阶段不允许分次申请，已有付款申请占用该阶段额度");
  }
  if (stage.allowsInstallments === false && requestedAmountCents !== remainingCents) {
    throw new BadRequestException(
      `该付款阶段不允许分次申请，本次申请金额必须等于当前可申请金额 ${formatMoneyCentsAsYuan(
        remainingCents > 0n ? remainingCents : 0n
      )} 元`
    );
  }
  if (requestedAmountCents > remainingCents) {
    throw new BadRequestException(
      `合同付款阶段当前可申请金额不足，当前最多可申请 ${formatMoneyCentsAsYuan(
        remainingCents > 0n ? remainingCents : 0n
      )} 元`
    );
  }
}

export async function assertTextAgreementCapacity(
  tx: Prisma.TransactionClient,
  payment: { id: string; contractId: string; contractVersionId: string; projectId: string },
  proposedOccupiedCents: bigint
): Promise<void> {
  await lockContractAdvancePaymentRows(tx, payment.contractId);
  const version = await tx.contractVersion.findUnique({
    where: { id: payment.contractVersionId },
    select: { id: true, contractId: true, effectiveAt: true, amountCents: true, amountYuan: true, amountLimitType: true }
  });
  if (!version || version.contractId !== payment.contractId) {
    throw new ConflictException("付款申请的冻结合同版本不可核对");
  }
  const limit = await readTextAgreementContractLimit(tx, version, payment.projectId);
  await assertDirectPaymentApplicationCapacity(tx, version, null, proposedOccupiedCents, limit, payment.id);
}

export async function assertContractDuePaymentCapacity(
  tx: Prisma.TransactionClient,
  settlement: {
    id: string;
    contractId: string;
    contractVersionId?: string;
    amountCents: bigint;
    paymentTermsVersionId: string;
  },
  requestedAmountCents: bigint
): Promise<void> {
  await assertContractDuePaymentCapacityForContract(
    tx,
    settlement.contractId,
    settlement.paymentTermsVersionId,
    requestedAmountCents
  );
}

async function assertContractDuePaymentCapacityForContract(
  tx: Prisma.TransactionClient,
  contractId: string,
  paymentTermsVersionId: string | undefined,
  requestedAmountCents: bigint
): Promise<void> {
  const paymentTermsStageClient = (tx as unknown as {
    paymentTermsStage?: {
      findMany: (args: {
        where: {
          paymentTermsVersionId: { in: string[] };
          OR: Array<{ basis?: string; stageType?: string }>;
        };
        select: {
          paymentTermsVersionId: true;
          stageType: true;
          basis: true;
          ratioBps: true;
          fixedAmountCents: true;
          triggerAnchor: true;
          dueDays: true;
          advanceDeductionMode: true;
          advanceDeductionRatioBps: true;
          advanceDeductionStartRatioBps: true;
        };
      }) => Promise<
        Array<{
          paymentTermsVersionId: string;
          stageType: string;
          basis: string;
          ratioBps: number | null;
          fixedAmountCents: bigint | null;
          triggerAnchor: string;
          dueDays: number;
          advanceDeductionMode: string | null;
          advanceDeductionRatioBps: number | null;
          advanceDeductionStartRatioBps: number | null;
        }>
      >;
    };
    settlementArchiveFile?: {
      findMany: (args: {
        where: {
          settlementId: { in: string[] };
          status: string;
          confirmedAt: { not: null };
        };
        select: { settlementId: true; confirmedAt: true };
      }) => Promise<Array<{ settlementId: string; confirmedAt: Date | null }>>;
    };
  });

  if (!paymentTermsStageClient.paymentTermsStage || !paymentTermsStageClient.settlementArchiveFile) {
    return;
  }

  await lockContractPaymentCapacityRows(tx, contractId);

  const contractSettlements = await tx.settlement.findMany({
    where: {
      contractId,
      status: { in: [...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES] }
    },
    select: {
      id: true,
      status: true,
      amountCents: true,
      paidAmountCents: true,
      contractVersionId: true,
      isFinal: true,
      paymentTermsVersionId: true,
      sourceType: true,
      sourceTakeoverId: true
    }
  });
  const settlementIds = contractSettlements.map((row) => row.id);
  const historicalBalance = await confirmedHistoricalBalanceForContract(tx, contractId);
  const paymentTermsVersionIds = [
    ...new Set([
      ...contractSettlements.map((row) => row.paymentTermsVersionId),
      ...(historicalBalance?.paymentTermsVersionId ? [historicalBalance.paymentTermsVersionId] : []),
      ...(paymentTermsVersionId ? [paymentTermsVersionId] : [])
    ])
  ];

  if (!paymentTermsVersionIds.length) {
    throw new BadRequestException("合同应付款当前可申请金额不足，当前最多可申请 0.00 元");
  }

  const [
    paymentTermsStages,
    settlementArchiveFiles,
    contractPaymentRequests,
    proxyPaidAmountCents,
    convertedTemporaryAdvanceCents
  ] =
    await Promise.all([
      paymentTermsStageClient.paymentTermsStage.findMany({
        where: {
          paymentTermsVersionId: { in: paymentTermsVersionIds },
          OR: [{ basis: "current_settlement" }, { stageType: "advance" }]
        },
        select: {
          paymentTermsVersionId: true,
          stageType: true,
          basis: true,
          ratioBps: true,
          fixedAmountCents: true,
          triggerAnchor: true,
          dueDays: true,
          advanceDeductionMode: true,
          advanceDeductionRatioBps: true,
          advanceDeductionStartRatioBps: true
        }
      }),
      loadSettlementPaymentConfirmationFacts(tx, settlementIds),
      tx.paymentRequest.findMany({
        where: {
          contractId,
          sourceType: { in: ["settlement", "contract_due", "signed_settlement"] },
          status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
        },
        select: {
          settlementId: true,
          sourceType: true,
          status: true,
          requestedAmountCents: true,
          approvedAmountCents: true,
          paidAmountCents: true,
          remainingWithdrawnCents: true
        }
      }),
      sumProjectProxyPaymentCentsForContract(tx, contractId, settlementIds),
      loadConvertedTemporaryAdvanceForContract(tx, contractId)
    ]);
  const advancePaymentRequests = await tx.paymentRequest.findMany({
    where: {
      contractId,
      sourceType: "contract_advance",
      status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES, "paid"] }
    },
    select: {
      paymentTermsVersionId: true,
      status: true,
      requestedAmountCents: true,
      approvedAmountCents: true,
      paidAmountCents: true,
      remainingWithdrawnCents: true
    }
  });
  const contractAmountCentsByPaymentTermsVersionId =
    await contractAmountCentsByPaymentTermsVersionIdForCapacity(
    tx,
    contractSettlements
  );

  const capacity = calculateContractDuePaymentCapacityBigInt({
    asOf: new Date(),
    settlements: contractSettlements,
    paymentTermsStages,
    settlementArchiveFiles,
    paymentRequests: contractPaymentRequests,
    proxyPaidAmountCents,
    convertedTemporaryAdvanceCents,
    contractAmountCents: paymentTermsVersionId
      ? contractAmountCentsByPaymentTermsVersionId[paymentTermsVersionId]
      : undefined,
    contractAmountCentsByPaymentTermsVersionId,
    advancePaymentRequests,
    historicalBalance
  });

  if (dbMoneyToBigInt(requestedAmountCents, "付款申请金额") > capacity.remainingCents) {
    throw new BadRequestException(
      `合同应付款当前可申请金额不足，当前最多可申请 ${formatMoneyCentsAsYuan(
        capacity.remainingCents > 0n ? capacity.remainingCents : 0n
      )} 元`
    );
  }
}

/**
 * 实付时再次校验已签结算依据：同一合同 advisory lock 下重读累计结算与全部占用，
 * 当前申请自身在途金额先还原，再判断本次实付是否仍可被合同累计覆盖。
 */
export async function assertSignedSettlementPaymentExecutionCapacity(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma" | "takeoverBalances">,
  tx: Prisma.TransactionClient,
  payment: PaymentExecutionLockRow,
  amountCents: bigint,
  actorUserId: string
): Promise<void> {
  if (!payment.signedSettlementId) {
    throw new ConflictException("付款申请缺少已签结算依据，请刷新并核对原申请");
  }
  const signedSettlement = await tx.signedContractSettlement.findUnique({
    where: { id: payment.signedSettlementId },
    select: { id: true, contractKind: true, contractId: true, state: true }
  });
  if (!signedSettlement) {
    throw new ConflictException("未找到付款申请关联的已签结算，请刷新后核对");
  }
  if (
    !payment.contractId ||
    !payment.contractVersionId ||
    signedSettlement.contractKind !== SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND ||
    signedSettlement.contractId !== payment.contractId
  ) {
    throw new ConflictException("付款申请的已签结算依据与合同不一致，请核对原申请");
  }
  if (signedSettlement.state !== "confirmed") {
    throw new ConflictException("已签结算依据已失效，不能登记实付");
  }
  await assertHistoricalTakeoverPaymentReady(deps, tx, {
    contractId: payment.contractId,
    contractVersionId: payment.contractVersionId,
    sourceType: "signed_settlement",
    actorUserId,
    actionLabel: "登记实付"
  });

  await lockContractPaymentCapacityRows(tx, payment.contractId);
  const basis = await loadSignedSettlementPaymentBasis(tx, payment.contractId, {
    lock: true
  });
  if (basis.suspended) {
    await recordPaymentCapacityBlocked(deps, tx, {
      actorUserId,
      businessType: "payment_request",
      businessId: payment.id,
      reason: "signed_settlement_capacity_suspended",
      contractId: payment.contractId,
      signedSettlementId: payment.signedSettlementId,
      requestedAmountCents: amountCents,
      basis
    });
    throw new ConflictException(
      "合同已签结算累计可付金额不足，相关未付申请已暂停；请撤回或调整未付金额，或待新结算补足后再办理"
    );
  }
  // 新确认一期可能调增或调减累计；不因“已不是最新”直接阻止旧申请实付，
  // 但本次实付仍须被最新合同累计覆盖（自身在途先还原）。
  const currentOutstanding = paymentRequestOutstandingCents(payment);
  const availableCents = basis.rawRemainingCents + currentOutstanding;
  if (amountCents > availableCents) {
    await recordPaymentCapacityBlocked(deps, tx, {
      actorUserId,
      businessType: "payment_request",
      businessId: payment.id,
      reason: "signed_settlement_execution_exceeded",
      contractId: payment.contractId,
      signedSettlementId: payment.signedSettlementId,
      requestedAmountCents: amountCents,
      basis
    });
    throw new BadRequestException(
      `合同已签结算累计可付金额不足，当前最多可实付 ${
        availableCents > 0n ? formatMoneyCentsAsYuan(availableCents) : "0.00"
      } 元`
    );
  }
  await recordPaymentCapacityRecheck(deps, tx, {
    actorUserId,
    paymentId: payment.id,
    stage: "execution",
    contractId: payment.contractId,
    signedSettlementId: payment.signedSettlementId,
    amountCents,
    availableCents,
    basis
  });
}

/**
 * 审批通过（最后节点）时按最新合同累计与全部在途占用重校：
 * 调减结算导致合计未付超过新余额时暂停全部受影响申请，不自动挑先付者；
 * 后续新结算使余额足够时由同一计算自动解除暂停。
 */
export async function assertSignedSettlementApprovalCapacity(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma">,
  tx: Prisma.TransactionClient,
  payment: {
    id: string;
    code: string;
    contractId: string;
    contractVersionId: string;
    signedSettlementId: string | null;
    sourceType: string;
    status: string;
    requestedAmountCents: bigint;
    approvedAmountCents: bigint | null;
    paidAmountCents: bigint;
  },
  approvedAmountCents: bigint,
  actorUserId: string
): Promise<void> {
  if (!payment.signedSettlementId) {
    throw new ConflictException("付款申请缺少已签结算依据，请刷新并核对原申请");
  }
  const signedSettlement = await tx.signedContractSettlement.findUnique({
    where: { id: payment.signedSettlementId },
    select: { id: true, contractKind: true, contractId: true, state: true }
  });
  if (!signedSettlement) {
    throw new ConflictException("未找到付款申请关联的已签结算，请刷新后核对");
  }
  if (
    !payment.contractId ||
    !payment.contractVersionId ||
    signedSettlement.contractKind !== SIGNED_SETTLEMENT_PAYMENT_CONTRACT_KIND ||
    signedSettlement.contractId !== payment.contractId
  ) {
    throw new ConflictException("付款申请的已签结算依据与合同不一致，请核对原申请");
  }
  if (signedSettlement.state !== "confirmed") {
    throw new ConflictException("已签结算依据已失效，不能完成付款审批");
  }

  await lockContractPaymentCapacityRows(tx, payment.contractId);
  const basis = await loadSignedSettlementPaymentBasis(tx, payment.contractId, {
    lock: true
  });
  if (basis.suspended) {
    await recordPaymentCapacityBlocked(deps, tx, {
      actorUserId,
      businessType: "payment_request",
      businessId: payment.id,
      reason: "signed_settlement_capacity_suspended",
      contractId: payment.contractId,
      signedSettlementId: payment.signedSettlementId,
      requestedAmountCents: approvedAmountCents,
      basis
    });
    throw new ConflictException(
      "合同已签结算累计可付金额不足，相关未付申请已暂停；请撤回或调整未付金额，或待新结算补足后再办理"
    );
  }
  const currentOutstanding = paymentRequestOutstandingCents(payment);
  const availableCents = basis.rawRemainingCents + currentOutstanding;
  if (approvedAmountCents > availableCents) {
    await recordPaymentCapacityBlocked(deps, tx, {
      actorUserId,
      businessType: "payment_request",
      businessId: payment.id,
      reason: "signed_settlement_approval_exceeded",
      contractId: payment.contractId,
      signedSettlementId: payment.signedSettlementId,
      requestedAmountCents: approvedAmountCents,
      basis
    });
    throw new BadRequestException(
      `合同已签结算累计可付金额不足，当前最多可批准 ${
        availableCents > 0n ? formatMoneyCentsAsYuan(availableCents) : "0.00"
      } 元`
    );
  }
  await recordPaymentCapacityRecheck(deps, tx, {
    actorUserId,
    paymentId: payment.id,
    stage: "approval",
    contractId: payment.contractId,
    signedSettlementId: payment.signedSettlementId,
    amountCents: approvedAmountCents,
    availableCents,
    basis
  });
}

async function recordPaymentCapacityRecheck(
  deps: Pick<PaymentRequestDependencies, "audit">,
  tx: Prisma.TransactionClient,
  input: {
    actorUserId: string;
    paymentId: string;
    stage: "approval" | "execution";
    contractId: string;
    signedSettlementId: string;
    amountCents: bigint;
    availableCents: bigint;
    basis: SignedSettlementPaymentBasis;
  }
): Promise<void> {
  await deps.audit.record(tx, {
    actorUserId: input.actorUserId,
    action: "payment.capacity.recheck",
    businessType: "payment_request",
    businessId: input.paymentId,
    metadata: {
      stage: input.stage,
      contractId: input.contractId,
      signedSettlementId: input.signedSettlementId,
      amountCents: moneyCentsToApi(input.amountCents),
      availableCents: moneyCentsToApi(input.availableCents),
      confirmedCents: moneyCentsToApi(input.basis.confirmedCents),
      netPaidCents: moneyCentsToApi(input.basis.netPaidCents),
      occupiedCents: moneyCentsToApi(input.basis.occupiedCents),
      outstandingCents: moneyCentsToApi(input.basis.outstandingCents),
      advancePaidCents: moneyCentsToApi(input.basis.advancePaidCents),
      unsettledAdvanceCents: moneyCentsToApi(input.basis.unsettledAdvanceCents),
      overpayCents: moneyCentsToApi(input.basis.overpayCents),
      abnormalOverpayCents: moneyCentsToApi(input.basis.abnormalOverpayCents),
      suspended: input.basis.suspended
    }
  });
}

export async function recordPaymentCapacityBlocked(
  deps: Pick<PaymentRequestDependencies, "audit" | "prisma">,
  tx: Prisma.TransactionClient,
  input: {
    actorUserId?: string;
    businessType: "contract" | "payment_request";
    businessId: string;
    reason: string;
    contractId: string;
    signedSettlementId: string;
    requestedAmountCents: bigint;
    basis: SignedSettlementPaymentBasis;
  }
): Promise<void> {
  if (!input.actorUserId) {
    return;
  }
  const auditClient = auditClientOutsideFailedTransaction(deps, tx);
  await deps.audit.record(auditClient, {
    actorUserId: input.actorUserId,
    action: "payment.capacity.blocked",
    businessType: input.businessType,
    businessId: input.businessId,
    metadata: {
      reason: input.reason,
      contractId: input.contractId,
      signedSettlementId: input.signedSettlementId,
      requestedAmountCents: moneyCentsToApi(input.requestedAmountCents),
      remainingCents: moneyCentsToApi(input.basis.remainingCents),
      confirmedCents: moneyCentsToApi(input.basis.confirmedCents),
      occupiedCents: moneyCentsToApi(input.basis.occupiedCents),
      outstandingCents: moneyCentsToApi(input.basis.outstandingCents),
      advancePaidCents: moneyCentsToApi(input.basis.advancePaidCents),
      unsettledAdvanceCents: moneyCentsToApi(input.basis.unsettledAdvanceCents),
      overpayCents: moneyCentsToApi(input.basis.overpayCents),
      abnormalOverpayCents: moneyCentsToApi(input.basis.abnormalOverpayCents),
      suspended: input.basis.suspended
    }
  });
}

export async function lockContractPaymentCapacityRows(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<void> {
  await lockContractAdvancePaymentRows(tx, contractId);
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Settlement"
      WHERE "contractId" = ${contractId}
        AND "status" IN (${Prisma.join([...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES])})
      FOR UPDATE
    `);
}

export async function contractAmountCentsByPaymentTermsVersionIdForCapacity(
  tx: Prisma.TransactionClient,
  contractSettlements: Array<{
    amountCents: bigint;
    contractVersionId?: string;
    paymentTermsVersionId: string;
  }>
): Promise<Record<string, bigint>> {
  const contractVersionClient = (tx as unknown as {
    contractVersion?: {
      findMany: (args: {
        where: { id: { in: string[] } };
        select: { id: true; amountCents: true };
      }) => Promise<Array<{ id: string; amountCents: bigint }>>;
    };
  }).contractVersion;
  const versionIds = [
    ...new Set(contractSettlements.map((settlement) => settlement.contractVersionId).filter(Boolean))
  ] as string[];
  const amountByVersionId =
    contractVersionClient && versionIds.length
      ? new Map(
          (
            await contractVersionClient.findMany({
              where: { id: { in: versionIds } },
              select: { id: true, amountCents: true }
            })
          ).map((version) => [version.id, version.amountCents])
        )
      : new Map<string, bigint>();

  const fallbackAmountCents = sumMoneyCents(
    contractSettlements.map((settlement) => settlement.amountCents)
  );
  const amountByTermsId: Record<string, bigint> = {};
  for (const settlement of contractSettlements) {
    amountByTermsId[settlement.paymentTermsVersionId] =
      (settlement.contractVersionId
        ? amountByVersionId.get(settlement.contractVersionId)
        : undefined) ?? fallbackAmountCents;
  }

  return amountByTermsId;
}

export async function lockContractAdvancePaymentRows(
  tx: Prisma.TransactionClient,
  contractId: string
): Promise<void> {
  await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id"
      FROM "Contract"
      WHERE "id" = ${contractId}
      FOR UPDATE
    `);
}

export async function sumProjectProxyPaymentCents(
  tx: Prisma.TransactionClient,
  settlementId: string
): Promise<bigint> {
  const projectProxyPaymentClient = (tx as unknown as {
    projectProxyPayment?: {
      findMany: (args: {
        where: { settlementId: string; voidedAt: null };
        select: { amountCents: true };
      }) => Promise<Array<{ amountCents: bigint }>>;
    };
  }).projectProxyPayment;

  if (!projectProxyPaymentClient) {
    return 0n;
  }

  const payments = await projectProxyPaymentClient.findMany({
    where: { settlementId, voidedAt: null },
    select: { amountCents: true }
  });

  return sumMoneyCents(payments.map((payment) => payment.amountCents)) + await contractProxyPaid(tx, `settlement:${settlementId}`);
}

async function sumProjectProxyPaymentCentsForContract(
  tx: Prisma.TransactionClient,
  contractId: string,
  settlementIds: string[]
): Promise<bigint> {
  const projectProxyPaymentClient = (tx as unknown as {
    projectProxyPayment?: {
      findMany: (args: {
        where: {
          voidedAt: null;
          OR: Array<{ contractId: string } | { settlementId: { in: string[] } }>;
        };
        select: { amountCents: true };
      }) => Promise<Array<{ amountCents: bigint }>>;
    };
  }).projectProxyPayment;

  if (!projectProxyPaymentClient) {
    return 0n;
  }

  const payments = await projectProxyPaymentClient.findMany({
    where: {
      voidedAt: null,
      OR: [
        { contractId },
        ...(settlementIds.length > 0 ? [{ settlementId: { in: settlementIds } }] : [])
      ]
    },
    select: { amountCents: true }
  });

  return sumMoneyCents(payments.map((payment) => payment.amountCents)) + await contractProxyPaidForContract(tx, contractId);
}

export async function sumContractDueAllocatedCentsForSettlement(
  tx: Prisma.TransactionClient,
  settlementId: string
): Promise<bigint> {
  const client = tx as unknown as {
    paymentExecutionAllocation?: {
      findMany: (args: {
        where: {
          settlementId?: string;
          paymentExecutionId?: { in: string[] };
          allocationType: { in: string[] } | string;
        };
        select: {
          paymentExecutionId?: true;
          allocationType?: true;
          amountCents: true;
        };
      }) => Promise<
        Array<{
          paymentExecutionId?: string;
          allocationType?: string;
          amountCents: bigint;
        }>
      >;
    };
    paymentExecution?: {
      findMany?: (args: {
        where: { id: { in: string[] } };
        select: { id: true; amountCents: true };
      }) => Promise<Array<{ id: string; amountCents: bigint }>>;
    };
    paymentExecutionRefund?: {
      findMany?: (args: {
        where: { paymentExecutionId: { in: string[] }; executionType: string };
        select: { paymentExecutionId: true; amountCents: true };
      }) => Promise<Array<{ paymentExecutionId: string | null; amountCents: bigint }>>;
    };
    paymentExecutionCorrection?: {
      findMany?: (args: {
        where: { paymentExecutionId: { in: string[] }; status: string };
        select: { paymentExecutionId: true; amountDeltaCents: true };
      }) => Promise<Array<{ paymentExecutionId: string; amountDeltaCents: bigint }>>;
    };
  };
  const allocationClient = client.paymentExecutionAllocation;

  if (!allocationClient) {
    return 0n;
  }

  const allocations = await allocationClient.findMany({
    where: {
      settlementId,
      allocationType: { in: ["contract_due_payment", "advance_deduction"] }
    },
    select: { paymentExecutionId: true, allocationType: true, amountCents: true }
  });
  if (!allocations.length) {
    return 0n;
  }

  const cashExecutionIds = [
    ...new Set(
      allocations
        .filter((a) => a.allocationType !== "advance_deduction" && typeof a.paymentExecutionId === "string" && a.paymentExecutionId.length > 0)
        .map((a) => a.paymentExecutionId!)
    )
  ];

  const [executions, refunds, corrections] = cashExecutionIds.length
    ? await Promise.all([
        typeof client.paymentExecution?.findMany === "function"
          ? client.paymentExecution.findMany({
              where: { id: { in: cashExecutionIds } },
              select: { id: true, amountCents: true }
            })
          : Promise.resolve([]),
        typeof client.paymentExecutionRefund?.findMany === "function"
          ? client.paymentExecutionRefund.findMany({
              where: {
                paymentExecutionId: { in: cashExecutionIds },
                executionType: "payment_execution"
              },
              select: { paymentExecutionId: true, amountCents: true }
            })
          : Promise.resolve([]),
        typeof client.paymentExecutionCorrection?.findMany === "function"
          ? client.paymentExecutionCorrection.findMany({
              where: {
                paymentExecutionId: { in: cashExecutionIds },
                status: "confirmed"
              },
              select: { paymentExecutionId: true, amountDeltaCents: true }
            })
          : Promise.resolve([])
      ])
    : [[], [], []];

  const execAmountById = new Map(executions.map((e) => [e.id, e.amountCents]));
  const refundByExecId = new Map<string, bigint>();
  for (const r of refunds) {
    if (!r.paymentExecutionId) continue;
    refundByExecId.set(
      r.paymentExecutionId,
      (refundByExecId.get(r.paymentExecutionId) ?? 0n) + r.amountCents
    );
  }
  const correctionDeltaByExecId = new Map<string, bigint>();
  for (const c of corrections) {
    correctionDeltaByExecId.set(
      c.paymentExecutionId,
      (correctionDeltaByExecId.get(c.paymentExecutionId) ?? 0n) + c.amountDeltaCents
    );
  }

  // Group settlement's cash allocations by executionId to handle proportional reductions cleanly.
  const cashAllocatedInSettlementByExecId = new Map<string, bigint>();
  let totalCents = 0n;
  for (const allocation of allocations) {
    if (
      allocation.allocationType === "advance_deduction" ||
      !allocation.paymentExecutionId
    ) {
      totalCents += allocation.amountCents;
      continue;
    }
    cashAllocatedInSettlementByExecId.set(
      allocation.paymentExecutionId,
      (cashAllocatedInSettlementByExecId.get(allocation.paymentExecutionId) ?? 0n) +
        allocation.amountCents
    );
  }

  for (const [execId, allocatedCents] of cashAllocatedInSettlementByExecId) {
    const refunded = refundByExecId.get(execId) ?? 0n;
    const delta = correctionDeltaByExecId.get(execId) ?? 0n;
    const downwardReduction = refunded + (delta < 0n ? -delta : 0n);
    if (downwardReduction <= 0n) {
      totalCents += allocatedCents;
      continue;
    }
    const execOriginal = execAmountById.get(execId) ?? 0n;
    const denom = execOriginal > allocatedCents ? execOriginal : allocatedCents;
    const proportionalReduction =
      denom > 0n ? (allocatedCents * downwardReduction) / denom : downwardReduction;
    const net = allocatedCents - proportionalReduction;
    totalCents += net > 0n ? net : 0n;
  }

  return totalCents;
}

export function paymentRequestOutstandingCents(payment: {
  status: string;
  requestedAmountCents: bigint;
  approvedAmountCents: bigint | null;
  paidAmountCents: bigint;
  remainingWithdrawnCents?: bigint | null;
}): bigint {
  if (payment.remainingWithdrawnCents != null) {
    return 0n;
  }
  const payableAmountCents =
    ["approved_pending_payment", "partially_paid", "paid"].includes(payment.status)
      ? (payment.approvedAmountCents ?? payment.requestedAmountCents)
      : payment.requestedAmountCents;

  const outstanding = payableAmountCents - payment.paidAmountCents;
  return outstanding > 0n ? outstanding : 0n;
}
