import {
  readRegisteredProjectAdvanceStatus,
  registeredPaymentFingerprint
} from "./registered-payment-funding";
import {
  normalizeOutboundLoanOffsetInput,
  outboundLoanOffsetFingerprint
} from "./payment-outbound-loan-offset";
import { RecordRegisteredPaymentExecutionDto } from "./dto/record-registered-payment-execution.dto";
import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import {
  fundExecutionSelectionRefFingerprint
} from "./fund-execution-selection-ref.service";
import { postgresSqlState } from "../project/project-operating-constraint";
import { assertCurrentProjectFinanceStaff } from "./payment-request-access";
import { type PaymentRequestDependencies } from "./payment-request-common";
import {
  assertContractNotUpward,
  loadTakeoverRootDraftDataForContract
} from "../contract/contract-subject-guard";
import { type NormalizedPayerAttestation } from "./payment-request-payer-attestation";

type RegisteredPaymentCoordinates = {
  idempotencyKey: string;
  paymentId: string;
  actorUserId: string;
  amountCents: bigint;
  paidAt: Date;
};

export interface PaymentExecutionFactRow {
  id: string;
  idempotencyKey: string;
  paymentRequestId: string;
  settlementId: string | null;
  paymentSubjectType: string;
  companyEntityIdSnapshot: string | null;
  companyEntityNameSnapshot: string | null;
  companyEntityCreditCodeSnapshot: string | null;
  amountCents: bigint;
  paidAt: Date;
  executedByUserId: string;
  voucherFileId: string | null;
  payerAttestationFingerprint?: string | null;
}

export type NormalizedWagePayableBinding = Readonly<{
  payableRef: string;
  amountCents: bigint;
}>;

export function registeredPaymentResultUnconfirmed(idempotencyKey: string) {
  return new ConflictException({
    code: "PAYMENT_RESULT_UNCONFIRMED",
    resultStatus: "unconfirmed",
    idempotencyKey,
    message: "尚未确认实际付款登记结果，请保留原请求并先查询，不要重复登记"
  });
}

export function paymentPrismaErrorCode(error: unknown): string | undefined {
  const sqlState = postgresSqlState(error);
  if (sqlState) return sqlState;
  if (!error || typeof error !== "object") return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

export async function readRegisteredPaymentReceiptStatus(
  tx: Prisma.TransactionClient,
  execution: PaymentExecutionFactRow,
  coordinates: RegisteredPaymentCoordinates,
  input: RecordRegisteredPaymentExecutionDto
): Promise<"matched" | "mismatch" | "missing"> {
  const { paymentId, actorUserId, idempotencyKey, amountCents } = coordinates;
  const request = await tx.paymentRequest.findFirst({
    where: { OR: [{ id: paymentId }, { code: paymentId }] },
    select: { id: true, projectId: true }
  });
  if (!request || execution.paymentRequestId !== request.id) return "mismatch";
  const offsetClient = (tx as unknown as {
    paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
  }).paymentExecutionOutboundLoanOffset;
  const persistedOffset =
    typeof offsetClient?.findUnique === "function"
      ? await offsetClient.findUnique({ where: { paymentExecutionId: execution.id } })
      : null;
  const normalizedOffset = input.outboundLoanOffset
    ? normalizeOutboundLoanOffsetInput(input.outboundLoanOffset, amountCents)
    : null;
  const expectedOffsetFingerprint = normalizedOffset
    ? outboundLoanOffsetFingerprint({
        paymentRequestId: request.id,
        actorUserId,
        idempotencyKey,
        totalAmountCents: amountCents,
        cashPaidCents: normalizedOffset.cashPaidCents,
        offsetAmountCents: normalizedOffset.offsetAmountCents,
        counterpartyKey: normalizedOffset.counterpartyKey,
        offsetNote: normalizedOffset.offsetNote,
        crossPartyBasis: persistedOffset?.isCrossParty ? normalizedOffset.crossPartyBasis : null,
        crossPartyEvidenceFileId: persistedOffset?.isCrossParty
          ? normalizedOffset.crossPartyEvidenceFileId
          : null,
        ...(input.voidRemainingAfterPayment === true
          ? {
              voidRemainingAfterPayment: true,
              voidRemainingReason: (input.voidRemainingReason ?? "").trim()
            }
          : {})
      })
    : null;
  const receipt = await tx.registeredPaymentFunding.findUnique({ where: { executionId: execution.id } });
  if (!receipt) {
    if (persistedOffset && persistedOffset.cashPaidCents === 0n) {
      if (!normalizedOffset || normalizedOffset.cashPaidCents !== 0n) return "mismatch";
      if (!matchesRegisteredPaymentExecution(execution, coordinates)) return "mismatch";
      return persistedOffset.payloadFingerprint === expectedOffsetFingerprint ? "matched" : "mismatch";
    }
    return execution.voucherFileId === null && matchesRegisteredPaymentExecution(execution, coordinates) ? "missing" : "mismatch";
  }
  if (Boolean(persistedOffset) !== Boolean(normalizedOffset)) return "mismatch";
  if (persistedOffset && persistedOffset.payloadFingerprint !== expectedOffsetFingerprint) {
    return "mismatch";
  }
  if (receipt.payloadFingerprint !== registeredPaymentFingerprint(request.id, actorUserId, input)) return "mismatch";
  if (!input.confirmedProjectAdvance) return "matched";
  return readRegisteredProjectAdvanceStatus(tx, execution.id, {
    actorUserId, projectId: request.projectId, accountId: receipt.accountId, companyId: receipt.actualPayerId,
    input: input.confirmedProjectAdvance
  });
}

export function matchesRegisteredPaymentExecution(
  execution: PaymentExecutionFactRow,
  { idempotencyKey, actorUserId, amountCents, paidAt }: RegisteredPaymentCoordinates
) {
  return execution.idempotencyKey === idempotencyKey &&
    execution.executedByUserId === actorUserId &&
    execution.amountCents === amountCents &&
    execution.paidAt.getTime() === paidAt.getTime();
}

export async function readCommittedRegisteredPayment(deps: Pick<PaymentRequestDependencies, "prisma">, expected: RegisteredPaymentCoordinates & {
  executionId: string;
  input: RecordRegisteredPaymentExecutionDto;
}) {
  const { executionId, idempotencyKey, input } = expected;
  let committed: PaymentExecutionFactRow | null;
  try {
    // A fulfilled interactive callback is insufficient evidence for the HTTP receipt.
    committed = await deps.prisma!.$transaction(async tx => {
      const current = await tx.paymentExecution.findUnique({ where: { idempotencyKey } });
      if (!current || current.id !== executionId || !matchesRegisteredPaymentExecution(current, expected)) return null;
      const receiptStatus = await readRegisteredPaymentReceiptStatus(tx, current, expected, input);
      return receiptStatus === "matched" ? current : null;
    }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
  } catch {
    throw registeredPaymentResultUnconfirmed(idempotencyKey);
  }
  if (!committed) throw registeredPaymentResultUnconfirmed(idempotencyKey);
  return committed;
}

export async function lockPaymentExecutionReceipt(
  tx: Prisma.TransactionClient,
  idempotencyKey: string
) {
  await tx.$executeRaw(Prisma.sql`
      SELECT pg_advisory_xact_lock(
        hashtextextended(${`payment_execution:${idempotencyKey}`}, 0)
      )
    `);
}

export async function assertPaymentExecutionReceiptReplay(
  deps: Pick<PaymentRequestDependencies, "sharedAllocations">,
  tx: Prisma.TransactionClient,
  existing: PaymentExecutionFactRow,
  input: {
    paymentId: string;
    actorUserId: string;
    idempotencyKey: string;
    amountCents: bigint;
    paidAt: Date;
    voucherFileId: string | null;
    wagePayableBindings: readonly NormalizedWagePayableBinding[];
    payerAttestation: NormalizedPayerAttestation | null;
    observationSelectionRef: string | null;
    bankReceiptReference?: string;
    outboundLoanOffset?: ReturnType<typeof normalizeOutboundLoanOffsetInput>;
    voidRemainingAfterPayment?: boolean;
    voidRemainingReason?: string;
  }
) {
  const payment = await tx.paymentRequest.findFirst({
    where: {
      OR: [{ id: input.paymentId }, { code: input.paymentId }]
    },
    select: {
      id: true,
      projectId: true,
      contractId: true,
      settlementId: true,
      contractVersionId: true,
      paymentSubjectType: true,
      remainingWithdrawnCents: true,
      remainingVoidedAt: true,
      remainingVoidReason: true
    }
  });
  if (!payment || payment.paymentSubjectType !== "our_company" || !payment.contractVersionId) {
    throw new ConflictException("该付款实付登记幂等键已绑定不同的付款申请");
  }
  const version = await tx.contractVersion.findUnique({
    where: { id: payment.contractVersionId },
    select: {
      contractId: true,
      signingSubjectType: true,
      draftData: true,
      companyEntityIdSnapshot: true,
      companyEntityNameSnapshot: true,
      companyEntityCreditCodeSnapshot: true
    }
  });
  const contractId = payment.contractId ?? version?.contractId;
  const takeoverRootDraftData = contractId
    ? await loadTakeoverRootDraftDataForContract(tx, contractId)
    : undefined;
  assertContractNotUpward(version, takeoverRootDraftData);
  const companyEntityIdSnapshot = version?.companyEntityIdSnapshot?.trim();
  const companyEntityNameSnapshot = version?.companyEntityNameSnapshot?.trim();
  const companyEntityCreditCodeSnapshot =
    version?.companyEntityCreditCodeSnapshot?.trim();
  if (
    version?.signingSubjectType !== "our_company" ||
    !companyEntityIdSnapshot ||
    !companyEntityNameSnapshot ||
    !companyEntityCreditCodeSnapshot
  ) {
    throw new ConflictException("该付款实付登记幂等键的付款主体证据不完整");
  }
  assertSamePaymentExecutionFacts(existing, {
    idempotencyKey: input.idempotencyKey,
    paymentRequestId: payment.id,
    settlementId: payment.settlementId,
    amountCents: input.amountCents,
    paidAt: input.paidAt,
    actorUserId: input.actorUserId,
    voucherFileId: input.voucherFileId,
    companyEntityIdSnapshot,
    companyEntityNameSnapshot,
    companyEntityCreditCodeSnapshot,
    payerAttestationFingerprint: input.payerAttestation?.fingerprint ?? null
  });

  const offsetClient = (tx as unknown as {
    paymentExecutionOutboundLoanOffset?: Prisma.TransactionClient["paymentExecutionOutboundLoanOffset"];
  }).paymentExecutionOutboundLoanOffset;
  const persistedOffset =
    typeof offsetClient?.findUnique === "function"
      ? await offsetClient.findUnique({ where: { paymentExecutionId: existing.id } })
      : null;
  if (Boolean(persistedOffset) !== Boolean(input.outboundLoanOffset)) {
    throw new ConflictException("该付款实付登记幂等键已绑定不同的对外出借抵扣载荷");
  }
  if (persistedOffset && input.outboundLoanOffset) {
    const expectedFp = outboundLoanOffsetFingerprint({
      paymentRequestId: payment.id,
      actorUserId: input.actorUserId,
      idempotencyKey: input.idempotencyKey,
      totalAmountCents: input.amountCents,
      cashPaidCents: input.outboundLoanOffset.cashPaidCents,
      offsetAmountCents: input.outboundLoanOffset.offsetAmountCents,
      counterpartyKey: input.outboundLoanOffset.counterpartyKey,
      offsetNote: input.outboundLoanOffset.offsetNote,
      crossPartyBasis: persistedOffset.isCrossParty
        ? input.outboundLoanOffset.crossPartyBasis
        : null,
      crossPartyEvidenceFileId: persistedOffset.isCrossParty
        ? input.outboundLoanOffset.crossPartyEvidenceFileId
        : null,
      ...(input.voidRemainingAfterPayment === true
        ? {
            voidRemainingAfterPayment: true,
            voidRemainingReason: (input.voidRemainingReason ?? "").trim()
          }
        : {})
    });
    if (persistedOffset.payloadFingerprint !== expectedFp) {
      throw new ConflictException("该付款实付登记幂等键已绑定不同的对外出借抵扣载荷");
    }
  }

  const requestedVoidRemaining = input.voidRemainingAfterPayment === true;
  const requestedVoidReason = (input.voidRemainingReason ?? "").trim();
  const paymentRemainingVoidedAt =
    (payment as { remainingVoidedAt?: Date | null }).remainingVoidedAt ?? null;
  const paymentRemainingVoidReason =
    (payment as { remainingVoidReason?: string | null }).remainingVoidReason ?? null;
  let didVoidOnThisExecution = false;
  if (paymentRemainingVoidedAt != null) {
    const auditClient = (tx as unknown as {
      auditLog?: {
        findFirst?: (args: Record<string, unknown>) => Promise<{ metadata?: unknown } | null>;
      };
    }).auditLog;
    if (typeof auditClient?.findFirst === "function") {
      const voidAudit = await auditClient.findFirst({
        where: {
          action: "payment.request.remaining_voided",
          businessType: "payment_request",
          businessId: payment.id
        },
        orderBy: { createdAt: "desc" },
        select: { metadata: true }
      });
      if (voidAudit) {
        const meta =
          voidAudit.metadata && typeof voidAudit.metadata === "object" && !Array.isArray(voidAudit.metadata)
            ? (voidAudit.metadata as Record<string, unknown>)
            : null;
        if (meta && typeof meta.triggeredByExecutionId === "string") {
          didVoidOnThisExecution = meta.triggeredByExecutionId === existing.id;
        } else {
          didVoidOnThisExecution = false;
        }
      } else {
        didVoidOnThisExecution = true;
      }
    } else {
      didVoidOnThisExecution = true;
    }
  }
  if (requestedVoidRemaining !== didVoidOnThisExecution) {
    throw new ConflictException("该付款实付登记幂等键已绑定不同的作废余款选项");
  }
  if (requestedVoidRemaining && (paymentRemainingVoidReason ?? "").trim() !== requestedVoidReason) {
    throw new ConflictException("该付款实付登记幂等键已绑定不同的作废余款原因");
  }

  const bindingClient = (tx as unknown as {
    paymentExecutionWagePayableBinding?: {
      findMany(args: {
        where: { paymentExecutionId: string };
        select: { wagePayableRefId: true; amountCents: true };
      }): Promise<Array<{ wagePayableRefId: string; amountCents: bigint }>>;
    };
  }).paymentExecutionWagePayableBinding;
  if (!bindingClient && input.wagePayableBindings.length > 0) {
    throw new ConflictException("工资债权关联服务暂不可用，请稍后重试");
  }
  const persistedBindings = bindingClient
    ? await bindingClient.findMany({
        where: { paymentExecutionId: existing.id },
        select: { wagePayableRefId: true, amountCents: true }
      })
    : [];
  if (persistedBindings.length > 0 || input.wagePayableBindings.length > 0) {
    await assertCurrentProjectFinanceStaff(tx, input.actorUserId, payment.projectId);
  }
  if (
    persistedBindings.length !== input.wagePayableBindings.length ||
    persistedBindings.some((persisted) => {
      const requested = input.wagePayableBindings.find(
        (binding) => binding.payableRef === persisted.wagePayableRefId
      );
      return !requested || requested.amountCents !== persisted.amountCents;
    })
  ) {
    throw new ConflictException("幂等键已用于不同工资债权关联载荷");
  }

  if (input.bankReceiptReference || (persistedBindings.length > 0 && !input.observationSelectionRef)) {
    const bankReceiptReference = input.bankReceiptReference || null;
    const contractClaim = await tx.contractBankEventClaim.findUnique({
      where: { sourceType_sourceId: { sourceType: "payment_execution", sourceId: existing.id } }
    });
    const bank = contractClaim
      ? await tx.verifiedBankTransactionObservation.findUnique({ where: { id: contractClaim.observationId } })
      : null;
    if ((contractClaim && !bank) || (bank?.reference ?? null) !== bankReceiptReference) {
      throw new ConflictException("原实付银行流水引用已变化，不能复用提交凭据");
    }
  }

  const claimClient = (tx as unknown as {
    bankTransactionClaim?: {
      findUnique(args: {
        where: { paymentExecutionId: string };
      }): Promise<{ selectionRefFingerprint: string } | null>;
    };
  }).bankTransactionClaim;
  if (!claimClient) {
    if (input.observationSelectionRef) {
      throw new ConflictException("共享银行认领服务暂不可用，请刷新后重试");
    }
    return;
  }
  const claim = await claimClient.findUnique({
    where: { paymentExecutionId: existing.id }
  });
  if (!claim) {
    if (input.observationSelectionRef) {
      throw new ConflictException("该付款实付登记尚未建立共享银行认领");
    }
    return;
  }
  if (!input.observationSelectionRef || !deps.sharedAllocations) {
    throw new ConflictException(
      "该付款执行已认领银行流水，重放必须携带原短效选择引用"
    );
  }
  if (
    claim.selectionRefFingerprint !==
    fundExecutionSelectionRefFingerprint(input.observationSelectionRef)
  ) {
    throw new ConflictException("该付款实付登记已绑定不同的银行流水候选");
  }
  await deps.sharedAllocations.assertReplayInTransaction(tx, {
    actorUserId: input.actorUserId,
    auditRequestId: input.idempotencyKey,
    observationSelectionRef: input.observationSelectionRef,
    paymentExecutionId: existing.id,
    paymentRequestId: payment.id,
    projectId: payment.projectId,
    amountCents: input.amountCents,
    occurredAt: input.paidAt,
    wagePayableBindings: input.wagePayableBindings
  });
}

function assertSamePaymentExecutionFacts(
  existing: PaymentExecutionFactRow,
  expected: {
    idempotencyKey: string;
    paymentRequestId: string;
    settlementId: string | null;
    amountCents: bigint;
    paidAt: Date;
    actorUserId: string;
    voucherFileId: string | null;
    companyEntityIdSnapshot: string;
    companyEntityNameSnapshot: string;
    companyEntityCreditCodeSnapshot: string;
    payerAttestationFingerprint: string | null;
  }
): void {
  if (
    existing.idempotencyKey !== expected.idempotencyKey ||
    existing.paymentRequestId !== expected.paymentRequestId ||
    existing.settlementId !== expected.settlementId ||
    existing.paymentSubjectType !== "our_company" ||
    existing.companyEntityIdSnapshot !== expected.companyEntityIdSnapshot ||
    existing.companyEntityNameSnapshot !== expected.companyEntityNameSnapshot ||
    existing.companyEntityCreditCodeSnapshot !==
      expected.companyEntityCreditCodeSnapshot ||
    existing.amountCents !== expected.amountCents ||
    existing.paidAt.getTime() !== expected.paidAt.getTime() ||
    existing.executedByUserId !== expected.actorUserId ||
    existing.voucherFileId !== expected.voucherFileId ||
    (existing.payerAttestationFingerprint ?? null) !== expected.payerAttestationFingerprint
  ) {
    throw new ConflictException("该付款实付登记幂等键已绑定不同的持久事实");
  }
}

export async function resolveConcurrentPaymentExecution(deps: Pick<PaymentRequestDependencies, "prisma" | "sharedAllocations">, input: {
  paymentId: string;
  actorUserId: string;
  idempotencyKey: string;
  amountCents: bigint;
  paidAt: Date;
  voucherFileId: string | null;
  wagePayableBindings: readonly NormalizedWagePayableBinding[];
  payerAttestation: NormalizedPayerAttestation | null;
  observationSelectionRef: string | null;
  bankReceiptReference?: string;
  outboundLoanOffset?: ReturnType<typeof normalizeOutboundLoanOffsetInput>;
  voidRemainingAfterPayment?: boolean;
  voidRemainingReason?: string;
}): Promise<PaymentExecutionFactRow | null> {
  if (!deps.prisma) return null;
  return deps.prisma.$transaction(async (tx) => {
    await lockPaymentExecutionReceipt(tx, input.idempotencyKey);
    const existing = await tx.paymentExecution.findUnique({
      where: { idempotencyKey: input.idempotencyKey }
    });
    if (!existing) return null;
    await assertPaymentExecutionReceiptReplay(deps, tx, existing, input);
    return existing;
  });
}
