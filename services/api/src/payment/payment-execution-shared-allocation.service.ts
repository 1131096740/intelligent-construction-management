import { ConflictException, Injectable } from "@nestjs/common";
import { Prisma } from "@prisma/client";

import { fundExecutionSelectionRefFingerprint } from "./fund-execution-selection-ref.service";

type Transaction = Prisma.TransactionClient;

export type ClaimedPaymentWageBinding = Readonly<{
  payableRef: string;
  amountCents: bigint;
}>;

export type ClaimedPaymentExecutionInput = Readonly<{
  actorUserId: string;
  auditRequestId: string;
  observationSelectionRef: string;
  paymentExecutionId: string;
  paymentRequestId: string;
  projectId: string;
  amountCents: bigint;
  occurredAt: Date;
  wagePayableBindings: readonly ClaimedPaymentWageBinding[];
}>;

/**
 * Historical read-only idempotent replay verifier for already-recorded
 * bank-claimed payment executions. New wage-binding / bank-claim materialization
 * is retired; existing payment execution replay receipts continue to verify
 * immutable claim, line-sum, and 4-axis integrity.
 */
@Injectable()
export class PaymentExecutionSharedAllocationService {
  async assertReplayInTransaction(
    tx: Transaction,
    input: ClaimedPaymentExecutionInput
  ) {
    const claim = await tx.bankTransactionClaim.findUnique({
      where: { paymentExecutionId: input.paymentExecutionId }
    });
    if (!claim || claim.targetType !== "payment_execution") {
      throw new ConflictException("该付款执行没有可重放的共享银行认领");
    }
    if (
      claim.selectionRefFingerprint !==
      fundExecutionSelectionRefFingerprint(input.observationSelectionRef)
    ) {
      throw new ConflictException("付款执行共享银行认领与原始候选引用不一致");
    }
    const lines = await tx.executionAllocationLine.findMany({
      where: {
        paymentExecutionId: input.paymentExecutionId,
        executionType: "payment_execution"
      },
      orderBy: { lineNo: "asc" }
    });
    if (
      !lines.length ||
      lines.reduce((sum, line) => sum + line.amountCents, 0n) !==
        input.amountCents
    ) {
      throw new ConflictException("付款执行共享分配重放证据不完整");
    }
    const effects = await tx.executionAllocationAxisEffect.findMany({
      where: { executionAllocationLineId: { in: lines.map(({ id }) => id) } }
    });
    if (effects.length !== lines.length * 4) {
      throw new ConflictException("付款执行共享四轴重放证据不完整");
    }
    return { allocationLineCount: lines.length };
  }
}
