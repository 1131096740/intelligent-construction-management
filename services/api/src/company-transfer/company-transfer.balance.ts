import { Prisma } from "@prisma/client";
/** Existing project cash authority includes both V1 events and V2 confirmed executions, including the interval before receipt. */
export async function companyTransferProjectCash(tx: Prisma.TransactionClient, projectId: string) {
  const [r] = await tx.$queryRaw<Array<{ amount: bigint }>>(Prisma.sql`
    SELECT (
      coalesce((
        SELECT sum(
          CASE WHEN t."sourceProjectId" = ${projectId} THEN
            CASE e.kind WHEN 'outgoing' THEN -e."amountCents" WHEN 'returned' THEN e."amountCents" ELSE 0 END
            ELSE 0 END
          + CASE WHEN t."destinationProjectId" = ${projectId} THEN
            CASE WHEN e.kind = 'incoming' THEN e."amountCents" WHEN e."returnedIncomingEventId" IS NOT NULL THEN -e."amountCents" ELSE 0 END
            ELSE 0 END
        )
        FROM "CompanyTransferEvent" e JOIN "CompanyTransfer" t ON t.id = e."transferId"
        WHERE t."sourceProjectId" = ${projectId} OR t."destinationProjectId" = ${projectId}
      ), 0)
      + coalesce((
        SELECT sum(
          CASE WHEN t."sourceProjectId" = ${projectId} THEN -exec."amountCents" ELSE 0 END
          + CASE WHEN t."destinationProjectId" = ${projectId} THEN exec."amountCents" ELSE 0 END
        )
        FROM "RegisteredCompanyTransferExecution" exec JOIN "CompanyTransfer" t ON t.id = exec."transferId"
        WHERE exec."status" = 'confirmed'
          AND (t."sourceProjectId" = ${projectId} OR t."destinationProjectId" = ${projectId})
      ), 0)
    )::bigint AS amount`);
  return r?.amount ?? 0n;
}
export async function companyTransferReservedProxy(tx: Prisma.TransactionClient, id: string) {
  const [r] = await tx.$queryRaw<Array<{ amount: bigint }>>(Prisma.sql`
    SELECT coalesce(sum(
      (t."amountCents" - coalesce(t."voidedRemainingAmountCents", 0))
      - coalesce((SELECT sum(e."amountCents") FROM "CompanyTransferEvent" e WHERE e."transferId" = t."id" AND e."kind" = 'returned'), 0)
    ), 0)::bigint AS amount
    FROM "CompanyTransfer" t
    WHERE t."originalProxyId" = ${id} AND t."status" IN ('submitted', 'approved')
  `);
  return r?.amount ?? 0n;
}
