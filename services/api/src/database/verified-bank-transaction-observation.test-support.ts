import { ConflictException, ForbiddenException } from "@nestjs/common";
import { Prisma, type VerifiedBankTransactionObservation } from "@prisma/client";
import { createHash, randomUUID } from "node:crypto";

import { PrismaService } from "./prisma.service";
import { withSerializableRetry } from "./serializable-transaction";

export type RecordVerifiedBankTransactionObservationInput = Readonly<{
  reference: string;
  payerVerificationId: string;
  transactionSourceType: string;
  transactionSourceId: string;
  transactionSourceIdentity: string;
  transactionEvidenceFileId: string;
  transactionExecutedByUserId: string;
  amountCents: bigint;
  currencyCode: "CNY";
  direction: "inflow" | "outflow";
  occurredAt: Date;
  createdByUserId: string;
  auditRequestId: string;
}>;

function canonical(value: unknown): unknown {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, nested]) => [key, canonical(nested)])
    );
  }
  return value;
}

function observationPayloadFingerprint(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonical({ action: "create_case", payload })))
    .digest("hex");
}

/**
 * Test-support helper for recording confirmed VerifiedBankTransactionObservation
 * rows in isolated PG16 concurrency / acceptance suites.
 */
export class VerifiedBankTransactionObservationService {
  constructor(private readonly prisma: PrismaService) {}

  async record(input: RecordVerifiedBankTransactionObservationInput) {
    return withSerializableRetry(
      this.prisma,
      (tx) => this.recordInTransaction(tx, input),
      { timeout: 15_000 }
    );
  }

  async recordInTransaction(
    tx: Prisma.TransactionClient,
    input: RecordVerifiedBankTransactionObservationInput
  ) {
    const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET?.trim();
    if (!secret) throw new ForbiddenException("资金执行受控写入密钥未配置");
    const [verification, evidence, executedBy] = await Promise.all([
      tx.paymentExecutionPayerVerification.findUnique({
        where: { id: input.payerVerificationId }
      }),
      tx.fileObject.findUnique({
        where: { id: input.transactionEvidenceFileId }
      }),
      tx.user.findUnique({
        where: { id: input.transactionExecutedByUserId },
        select: { id: true, isActive: true }
      })
    ]);
    if (
      !verification ||
      verification.status !== "verified" ||
      !evidence ||
      evidence.storageStatus !== "active" ||
      !evidence.contentSha256 ||
      !executedBy?.isActive ||
      input.amountCents <= 0n ||
      !input.reference.trim() ||
      !input.transactionSourceType.trim() ||
      !input.transactionSourceId.trim() ||
      !input.transactionSourceIdentity.trim()
    ) {
      throw new ConflictException("银行流水观察的服务端核验事实不完整");
    }
    const payloadFingerprint = observationPayloadFingerprint({
      reference: input.reference,
      payerVerification: {
        id: verification.id,
        reference: verification.reference,
        holderCompanyEntityId: verification.holderCompanyEntityId,
        holderNameSnapshot: verification.holderNameSnapshot,
        holderCreditCodeSnapshot: verification.holderCreditCodeSnapshot,
        verificationReference: verification.verificationReference,
        verifiedByUserId: verification.verifiedByUserId,
        verifiedAt: verification.verifiedAt,
        verificationEvidenceFileId: verification.verificationEvidenceFileId,
        verificationEvidenceContentSha256:
          verification.verificationEvidenceContentSha256,
        sourceType: verification.sourceType,
        sourceRecordId: verification.sourceRecordId,
        issuedByDatabaseRole: verification.issuedByDatabaseRole
      },
      transaction: {
        sourceType: input.transactionSourceType,
        sourceId: input.transactionSourceId,
        sourceIdentity: input.transactionSourceIdentity,
        evidenceFileId: evidence.id,
        evidenceContentSha256: evidence.contentSha256,
        executedByUserId: input.transactionExecutedByUserId,
        amountCents: input.amountCents,
        currencyCode: input.currencyCode,
        direction: input.direction,
        occurredAt: input.occurredAt
      }
    });
    const data = {
      id: randomUUID(),
      reference: input.reference.trim(),
      payerVerificationId: verification.id,
      payerVerificationReference: verification.reference,
      holderCompanyEntityId: verification.holderCompanyEntityId,
      holderNameSnapshot: verification.holderNameSnapshot,
      holderCreditCodeSnapshot: verification.holderCreditCodeSnapshot,
      verificationReference: verification.verificationReference,
      verifiedByUserId: verification.verifiedByUserId,
      verifiedAt: verification.verifiedAt,
      verificationEvidenceFileId: verification.verificationEvidenceFileId,
      verificationEvidenceContentSha256:
        verification.verificationEvidenceContentSha256,
      verificationSourceType: verification.sourceType,
      verificationSourceRecordId: verification.sourceRecordId,
      verificationIssuedByDatabaseRole: verification.issuedByDatabaseRole,
      transactionSourceType: input.transactionSourceType.trim(),
      transactionSourceId: input.transactionSourceId.trim(),
      transactionSourceIdentity: input.transactionSourceIdentity.trim(),
      transactionEvidenceFileId: evidence.id,
      transactionEvidenceContentSha256: evidence.contentSha256,
      transactionExecutedByUserId: input.transactionExecutedByUserId,
      amountCents: input.amountCents,
      currencyCode: input.currencyCode,
      direction: input.direction,
      occurredAt: input.occurredAt,
      payloadFingerprint,
      createdByUserId: input.createdByUserId,
      auditAction: "observe",
      auditRequestId: input.auditRequestId,
      createdTransactionId: 0n,
      createdBackendPid: 0
    };
    const payload = JSON.stringify(data, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value
    );
    const [created] = await tx.$queryRaw<VerifiedBankTransactionObservation[]>`
      SELECT * FROM public.record_verified_bank_observation(${payload}::jsonb, ${secret})`;
    return created;
  }
}
