import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { snapshotApprovalSignature } from "../approval/approval-signature-snapshot";
import { VerifiedBankTransactionObservationService } from "../fund-execution/verified-bank-transaction-observation.service";

const digest = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * Test-only helper that records a confirmed VerifiedBankTransactionObservation
 * via the existing database function `public.issue_contract_bank_holder` for
 * PG16 tests exercising `company-owned` advance receipts and bank claim guards.
 */
export async function seedVerifiedBankObservationForTest(
  prisma: PrismaClient,
  input: {
    projectId: string | null;
    companyEntityId: string;
    accountNumber: string;
    bankReference: string;
    direction: "inflow" | "outflow";
    amountCents: string | bigint;
    occurredAt: string | Date;
    recordedByUserId: string;
    confirmedByUserId: string;
    evidenceFileId: string;
    holderEvidenceFileId: string;
    reason?: string;
  }
): Promise<{ verificationId: string; observationId: string; reference: string }> {
  const account = input.accountNumber.normalize("NFKC").replace(/[\s-]/gu, "");
  const accountHash = digest(account.toLowerCase());
  const bankIdentity = digest(
    `${input.companyEntityId}|${accountHash}|${input.bankReference.normalize("NFKC").replace(/\s/gu, "").toLowerCase()}`
  );
  const amount = typeof input.amountCents === "bigint" ? input.amountCents : BigInt(input.amountCents);
  const occurredAt = input.occurredAt instanceof Date ? input.occurredAt : new Date(input.occurredAt);
  const secret = process.env.OPERATING_LEDGER_DB_WRITE_SECRET?.trim();
  if (!secret) throw new Error("隔离测试银行流水核验缺少写入密钥");

  return prisma.$transaction(async (tx) => {
    const company = await tx.companyEntity.findUniqueOrThrow({
      where: { id: input.companyEntityId },
      select: { id: true, name: true, unifiedSocialCreditCode: true }
    });
    const evidenceFile = await tx.fileObject.findUniqueOrThrow({
      where: { id: input.evidenceFileId },
      select: { id: true, contentSha256: true }
    });
    const row = await tx.contractBankVerificationRequest.create({
      data: {
        projectId: input.projectId,
        companyEntityId: company.id,
        companyName: company.name,
        companyCreditCode: company.unifiedSocialCreditCode ?? "91000000000000000X",
        accountHash,
        accountLast4: account.slice(-4),
        bankReference: input.bankReference.trim(),
        bankIdentity,
        direction: input.direction,
        amountCents: amount,
        occurredAt,
        evidenceFileId: evidenceFile.id,
        evidenceSha256: evidenceFile.contentSha256 ?? "a".repeat(64),
        reason: input.reason ?? "隔离测试银行流水核验",
        recordedByUserId: input.recordedByUserId,
        idempotencyKey: randomUUID(),
        requestFingerprint: digest(randomUUID())
      }
    });
    const signature = await snapshotApprovalSignature(tx, input.confirmedByUserId, { required: true });
    const [issued] = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT public.issue_contract_bank_holder(
        ${row.id},
        ${input.confirmedByUserId},
        ${input.holderEvidenceFileId},
        ${signature.versionId},
        ${row.accountHash},
        ${secret}
      ) AS id
    `;
    const reference = `contract-bank:${row.id}`;
    const observation = await new VerifiedBankTransactionObservationService(prisma as never).recordInTransaction(tx, {
      reference,
      payerVerificationId: issued.id,
      transactionSourceType: "contract_bank_verification",
      transactionSourceId: row.id,
      transactionSourceIdentity: row.bankIdentity,
      transactionEvidenceFileId: row.evidenceFileId,
      transactionExecutedByUserId: row.recordedByUserId,
      amountCents: row.amountCents,
      currencyCode: "CNY",
      direction: row.direction as "inflow" | "outflow",
      occurredAt: row.occurredAt,
      createdByUserId: input.confirmedByUserId,
      auditRequestId: randomUUID()
    });
    await tx.contractBankVerificationRequest.update({
      where: { id: row.id },
      data: {
        status: "confirmed",
        confirmedByUserId: input.confirmedByUserId,
        confirmedAt: new Date(),
        signatureVersionId: signature.versionId,
        holderEvidenceFileId: input.holderEvidenceFileId,
        payerVerificationId: issued.id,
        observationId: observation.id
      }
    });
    return { verificationId: row.id, observationId: observation.id, reference };
  });
}
