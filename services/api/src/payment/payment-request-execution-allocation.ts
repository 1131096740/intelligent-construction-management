import { PAYMENT_TEXT_AGREEMENT_BASIS } from "./payment-text-agreement";
import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { dbMoneyToBigInt, parseMoneyCents } from "../money/decimal-money";
import { loadSettlementPaymentConfirmationFacts } from "./settlement-confirmation-facts";
import {
  allocateContractDuePaymentExecution,
  buildContractPaymentApplicationPreview,
  CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES,
  SETTLEMENT_CAPACITY_PAYMENT_STATUSES,
  sumMoneyCents
} from "./settlement-payment-capacity";
import {
  assertGenericContractPaymentStage,
  confirmedHistoricalBalanceForContract,
  contractAmountCentsByPaymentTermsVersionIdForCapacity,
  paymentRequestOutstandingCents
} from "./payment-request-capacity";
import { type PaymentExecutionLockRow } from "./payment-request-common";

export async function createContractDuePaymentExecutionAllocations(
  tx: Prisma.TransactionClient,
  payment: PaymentExecutionLockRow,
  paymentExecutionId: string,
  amountCents: bigint,
  paidAt: Date,
  actorUserId: string
): Promise<void> {
  if (payment.contractDueBasis === PAYMENT_TEXT_AGREEMENT_BASIS) {
    await tx.$executeRaw`SELECT public.jg_append_text_payment_allocation_v1(${paymentExecutionId}::text)`;
    return;
  }
  if (!payment.contractId || !payment.contractVersionId) {
    throw new BadRequestException("付款申请缺少关联合同或版本信息，不能分配我方实付");
  }
  const boundPayment = {
    ...payment,
    contractId: payment.contractId,
    contractVersionId: payment.contractVersionId
  };
  if (boundPayment.paymentTermsStageId && boundPayment.paymentTermsVersionId) {
    const [contractVersion, stage] = await Promise.all([
      tx.contractVersion.findUnique({
        where: { id: boundPayment.contractVersionId },
        select: { id: true, amountCents: true, effectiveAt: true }
      }),
      tx.paymentTermsStage.findUnique({
        where: { id: boundPayment.paymentTermsStageId },
        select: {
          id: true,
          paymentTermsVersionId: true,
          name: true,
          stageType: true,
          basis: true,
          ratioBps: true,
          fixedAmountCents: true,
          triggerAnchor: true,
          dueDays: true
        }
      })
    ]);

    if (!contractVersion || !contractVersion.effectiveAt) {
      throw new BadRequestException("合同生效事实缺失，不能登记实付");
    }
    assertGenericContractPaymentStage(stage, boundPayment.paymentTermsVersionId);

    const contractAmountCents = dbMoneyToBigInt(contractVersion.amountCents, "合同金额");
    const configuredAmountCents = stage!.fixedAmountCents !== null
      ? dbMoneyToBigInt(stage!.fixedAmountCents, "付款阶段固定金额")
      : (contractAmountCents * BigInt(Math.max(stage!.ratioBps ?? 0, 0))) / 10000n;
    const sourcePayableAmountCents = configuredAmountCents < contractAmountCents
      ? configuredAmountCents
      : contractAmountCents;
    const expectedPayableAt = new Date(
      contractVersion.effectiveAt.getTime() + Math.max(stage!.dueDays, 0) * 24 * 60 * 60 * 1000
    );

    await tx.paymentExecutionAllocation.createMany({
      data: [{
        paymentExecutionId,
        paymentRequestId: boundPayment.id,
        projectId: boundPayment.projectId,
        contractId: boundPayment.contractId,
        contractVersionId: contractVersion.id,
        settlementId: null,
        sourceType: "contract_due",
        allocationType: "contract_due_payment",
        sourceRowId: `contract:${boundPayment.paymentTermsVersionId}:${stage!.id}`,
        paymentTermsVersionId: boundPayment.paymentTermsVersionId,
        stageType: stage!.stageType,
        stageId: stage!.id,
        stageName: stage!.name,
        triggerAnchor: stage!.triggerAnchor,
        dueDays: stage!.dueDays,
        ratioBps: stage!.ratioBps,
        fixedAmountCents: stage!.fixedAmountCents,
        sourceEffectiveAt: contractVersion.effectiveAt,
        expectedPayableAt,
        sourcePayableAmountCents,
        amountCents,
        allocationOrder: 0,
        createdByUserId: actorUserId
      }]
    });
    return;
  }

  const contractSettlements = await tx.settlement.findMany({
    where: {
      contractId: boundPayment.contractId,
      status: { in: [...CONTRACT_DUE_PAYMENT_SETTLEMENT_STATUSES] }
    },
    select: {
      id: true,
      status: true,
      amountCents: true,
      paidAmountCents: true,
      contractVersionId: true,
      paymentTermsVersionId: true,
      isFinal: true,
      sourceType: true,
      sourceTakeoverId: true
    }
  });
  const settlementIds = contractSettlements.map((settlement) => settlement.id);
  const historicalBalance = await confirmedHistoricalBalanceForContract(
    tx,
    boundPayment.contractId
  );
  const paymentTermsVersionIds = [
    ...new Set([
      ...contractSettlements.map((settlement) => settlement.paymentTermsVersionId),
      ...(historicalBalance?.paymentTermsVersionId ? [historicalBalance.paymentTermsVersionId] : [])
    ])
  ];

  if (!settlementIds.length || !paymentTermsVersionIds.length) {
    throw new Error("未找到可分摊的有效结算来源，请先核对合同结算和历史期初结算");
  }

  const paymentRequestClient = tx.paymentRequest as unknown as {
    findMany: (args: {
      where: Record<string, unknown>;
      select: Record<string, boolean>;
    }) => Promise<Array<{
      id?: string;
      settlementId?: string | null;
      paymentTermsVersionId?: string | null;
      status: string;
      requestedAmountCents: bigint;
      approvedAmountCents: bigint | null;
      paidAmountCents: bigint;
    }>>;
  };
  const projectProxyPaymentClient = (tx as unknown as {
    projectProxyPayment?: {
      findMany: (args: {
        where: Record<string, unknown>;
        select: Record<string, boolean>;
      }) => Promise<Array<{ settlementId: string | null; amountCents: bigint }>>;
    };
  }).projectProxyPayment;

  const [
    paymentTermsStages,
    settlementArchiveFiles,
    existingAllocations,
    contractDuePaidRequests,
    settlementPaymentRequests,
    advancePaymentRequests,
    projectProxyPayments,
    contractAmountCentsByPaymentTermsVersionId
  ] = await Promise.all([
    tx.paymentTermsStage.findMany({
      where: {
        paymentTermsVersionId: { in: paymentTermsVersionIds },
        OR: [{ basis: "current_settlement" }, { stageType: "advance" }]
      },
      select: {
        id: true,
        name: true,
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
    tx.paymentExecutionAllocation.findMany({
      where: {
        contractId: boundPayment.contractId,
        allocationType: { in: ["contract_due_payment", "advance_deduction"] }
      },
      select: { paymentRequestId: true, allocationType: true, sourceRowId: true, amountCents: true }
    }),
    paymentRequestClient.findMany({
      where: {
        contractId: boundPayment.contractId,
        sourceType: "contract_due",
        settlementId: null,
        paidAmountCents: { gt: 0 }
      },
      select: {
        id: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true
      }
    }),
    paymentRequestClient.findMany({
      where: {
        contractId: boundPayment.contractId,
        sourceType: "settlement",
        settlementId: { in: settlementIds },
        status: { in: [...SETTLEMENT_CAPACITY_PAYMENT_STATUSES] }
      },
      select: {
        settlementId: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true,
        remainingWithdrawnCents: true
      }
    }),
    paymentRequestClient.findMany({
      where: {
        contractId: boundPayment.contractId,
        sourceType: "contract_advance",
        paymentTermsVersionId: { in: paymentTermsVersionIds },
        paidAmountCents: { gt: 0 }
      },
      select: {
        paymentTermsVersionId: true,
        status: true,
        requestedAmountCents: true,
        approvedAmountCents: true,
        paidAmountCents: true
      }
    }),
    projectProxyPaymentClient
      ? projectProxyPaymentClient.findMany({
          where: {
            voidedAt: null,
            OR: [{ contractId: boundPayment.contractId }, { settlementId: { in: settlementIds } }]
          },
          select: { settlementId: true, amountCents: true }
        })
      : Promise.resolve([]),
    contractAmountCentsByPaymentTermsVersionIdForCapacity(tx, contractSettlements)
  ]);

  const normalizedAdvancePaymentRequests = advancePaymentRequests.flatMap((request) =>
    request.paymentTermsVersionId
      ? [
          {
            paymentTermsVersionId: request.paymentTermsVersionId,
            status: request.status,
            requestedAmountCents: request.requestedAmountCents,
            approvedAmountCents: request.approvedAmountCents,
            paidAmountCents: request.paidAmountCents
          }
        ]
      : []
  );

  const preview = buildContractPaymentApplicationPreview({
    asOf: paidAt,
    settlements: contractSettlements,
    paymentTermsStages,
    settlementArchiveFiles,
    paymentRequests: [],
    advancePaymentRequests: normalizedAdvancePaymentRequests,
    contractAmountCentsByPaymentTermsVersionId,
    historicalBalance
  });
  const existingConsumptionRows = existingAllocations.map((allocation) => ({
    sourceRowId: allocation.sourceRowId,
    amountCents: allocation.amountCents
  }));
  const registerSyntheticConsumption = (
    syntheticAmountCents: bigint,
    sections = preview.sections
  ) => {
    if (syntheticAmountCents <= 0n) return;
    const syntheticAllocations = allocateContractDuePaymentExecution({
      amountCents: syntheticAmountCents,
      sections,
      existingAllocations: existingConsumptionRows
    });
    existingConsumptionRows.push(
      ...syntheticAllocations.map((allocation) => ({
        sourceRowId: allocation.sourceRowId,
        amountCents: allocation.amountCents
      }))
    );
  };

  for (const settlement of contractSettlements) {
    if ((settlement.paidAmountCents ?? 0n) <= 0n) continue;
    registerSyntheticConsumption(
      settlement.paidAmountCents ?? 0n,
      contractDueSectionsForSettlement(preview.sections, settlement.id)
    );
  }

  for (const settlementPayment of settlementPaymentRequests) {
    if (!settlementPayment.settlementId) continue;

    registerSyntheticConsumption(
      paymentRequestOutstandingCents(settlementPayment),
      contractDueSectionsForSettlement(preview.sections, settlementPayment.settlementId)
    );
  }

  for (const proxyPayment of projectProxyPayments) {
    const syntheticAmountCents = sumMoneyCents([proxyPayment.amountCents]);
    registerSyntheticConsumption(
      syntheticAmountCents,
      proxyPayment.settlementId
        ? contractDueSectionsForSettlement(preview.sections, proxyPayment.settlementId)
        : preview.sections
    );
  }

  const allocatedCentsByPaymentRequestId = existingAllocations
    .filter((allocation) => allocation.allocationType === "contract_due_payment")
    .reduce<Map<string, bigint>>(
      (totals, allocation) => {
        totals.set(
          allocation.paymentRequestId,
          (totals.get(allocation.paymentRequestId) ?? 0n) + allocation.amountCents
        );
        return totals;
      },
      new Map()
    );
  for (const paidRequest of contractDuePaidRequests) {
    if (!paidRequest.id) continue;
    const residualPaidCents =
      paidRequest.paidAmountCents - (allocatedCentsByPaymentRequestId.get(paidRequest.id) ?? 0n);
    registerSyntheticConsumption(residualPaidCents);
  }
  const existingAdvanceDeductionCents = sumMoneyCents(
    existingAllocations
      .filter((allocation) => allocation.allocationType === "advance_deduction")
      .map((allocation) => allocation.amountCents)
  );
  const configuredAdvanceDeductionCents = parseMoneyCents(
    preview.advanceDeduction.currentDeductionCents,
    "本次预付款扣回金额"
  );
  const residualAdvanceDeductionCents =
    configuredAdvanceDeductionCents > existingAdvanceDeductionCents
      ? configuredAdvanceDeductionCents - existingAdvanceDeductionCents
      : 0n;
  const advanceDeductionAllocations =
    residualAdvanceDeductionCents > 0n
      ? allocateContractDuePaymentExecution({
          amountCents: residualAdvanceDeductionCents,
          sections: preview.sections,
          existingAllocations: existingConsumptionRows
        })
      : [];
  existingConsumptionRows.push(
    ...advanceDeductionAllocations.map((allocation) => ({
      sourceRowId: allocation.sourceRowId,
      amountCents: allocation.amountCents
    }))
  );

  const allocations = allocateContractDuePaymentExecution({
    amountCents,
    sections: preview.sections,
    existingAllocations: existingConsumptionRows
  });

  if (!advanceDeductionAllocations.length && !allocations.length) {
    return;
  }

  const toAllocationRows = (
    allocationType: "advance_deduction" | "contract_due_payment",
    allocationRows: typeof allocations,
    allocationOrderOffset: number
  ) =>
    allocationRows.map((allocation, index) => ({
      paymentExecutionId,
      paymentRequestId: boundPayment.id,
      projectId: boundPayment.projectId,
      contractId: boundPayment.contractId,
      contractVersionId: allocation.contractVersionId,
      settlementId: allocation.settlementId,
      sourceType: "contract_due",
      allocationType,
      sourceRowId: allocation.sourceRowId,
      paymentTermsVersionId: allocation.paymentTermsVersionId,
      stageType: allocation.stageType,
      stageId: allocation.stageId,
      stageName: allocation.stageName,
      triggerAnchor: allocation.triggerAnchor,
      dueDays: allocation.dueDays,
      ratioBps: allocation.ratioBps,
      fixedAmountCents: allocation.fixedAmountCents,
      sourceEffectiveAt: allocation.sourceEffectiveAt,
      expectedPayableAt: allocation.expectedPayableAt,
      sourcePayableAmountCents: allocation.sourcePayableAmountCents,
      amountCents: allocation.amountCents,
      allocationOrder: allocationOrderOffset + index,
      createdByUserId: actorUserId
    }));

  await tx.paymentExecutionAllocation.createMany({
    data: [
      ...toAllocationRows("advance_deduction", advanceDeductionAllocations, 0),
      ...toAllocationRows(
        "contract_due_payment",
        allocations,
        advanceDeductionAllocations.length
      )
    ]
  });
}

function contractDueSectionsForSettlement(
  sections: ReturnType<typeof buildContractPaymentApplicationPreview>["sections"],
  settlementId: string
) {
  return sections
    .map((section) => ({
      ...section,
      rows: section.rows.filter((row) => row.settlementId === settlementId)
    }))
    .filter((section) => section.rows.length > 0);
}
