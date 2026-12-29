import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";

export async function seedConfirmedProjectOwnCashForTest(
  db: PrismaClient,
  input: {
    projectId: string;
    amountCents: bigint;
    occurredAt: Date;
    recordedByUserId: string;
    confirmedByUserId?: string;
    counterpartyName?: string;
  }
) {
  const confirmedByUserId = input.confirmedByUserId ?? input.recordedByUserId;
  let assignment = await db.projectAffiliateAssignment.findFirst({
    where: { projectId: input.projectId },
    orderBy: { effectiveFrom: "asc" }
  });
  if (!assignment) {
    const partyId = randomUUID();
    const versionId = randomUUID();
    await db.businessParty.create({
      data: {
        id: partyId,
        name: "合成施工企业",
        normalizedName: `合成施工企业-${partyId}`,
        createdByUserId: input.recordedByUserId
      }
    });
    await db.businessPartyVersion.create({
      data: {
        id: versionId,
        businessPartyId: partyId,
        versionNo: 1,
        snapshot: { name: "合成施工企业" },
        createdByUserId: input.recordedByUserId
      }
    });
    assignment = await db.projectAffiliateAssignment.create({
      data: {
        projectId: input.projectId,
        businessPartyId: partyId,
        businessPartyVersionId: versionId,
        affiliateNameSnapshot: "合成施工企业",
        effectiveFrom: new Date("2026-01-01T00:00:00.000Z"),
        changeReason: "合成自有资金测试",
        assignedByUserId: input.recordedByUserId
      }
    });
  }

  let signature = await db.handwrittenSignatureVersion.findFirst({
    where: { userId: confirmedByUserId },
    orderBy: { createdAt: "desc" }
  });
  if (!signature) {
    const sha = createHash("sha256").update(`sig-${randomUUID()}`).digest("hex");
    const sigFile = await db.fileObject.create({
      data: {
        bucket: "private-local",
        objectKey: `tests/own-cash-sig-${randomUUID()}.png`,
        originalName: "合成签名.png",
        mimeType: "image/png",
        sizeBytes: 64,
        contentSha256: sha,
        storageStatus: "active",
        uploadedByUserId: confirmedByUserId
      }
    });
    signature = await db.handwrittenSignatureVersion.create({
      data: {
        userId: confirmedByUserId,
        fileId: sigFile.id,
        contentSha256: sha,
        source: "canvas"
      }
    });
  }

  return db.projectUpstreamFundFact.create({
    data: {
      projectId: input.projectId,
      factType: "affiliate_remittance_to_company",
      entryKind: "original",
      effectDirection: "increase",
      occurredAt: input.occurredAt,
      amountCents: input.amountCents,
      counterpartyName: input.counterpartyName ?? "合成自有资金到账",
      basisType: "oral",
      fundOpeningTreatment: "included_in_opening",
      affiliateAssignmentId: assignment.id,
      affiliateBusinessPartyVersionId: assignment.businessPartyVersionId,
      affiliateNameSnapshot: assignment.affiliateNameSnapshot,
      idempotencyKey: randomUUID(),
      requestFingerprint: createHash("sha256")
        .update(`own-cash-${randomUUID()}`)
        .digest("hex"),
      recordedByUserId: input.recordedByUserId,
      recordedByRoleKey: "finance_staff",
      status: "confirmed",
      confirmedByUserId,
      confirmedAt: input.occurredAt,
      confirmationActionId: randomUUID(),
      confirmationSignatureVersionId: signature.id,
      confirmationSignatureFileId: signature.fileId,
      confirmationSignatureSha256: signature.contentSha256
    }
  });
}
