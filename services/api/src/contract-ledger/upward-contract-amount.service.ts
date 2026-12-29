import type { Prisma } from "@prisma/client";

export async function upwardAmountRevisions(
  tx: Pick<Prisma.TransactionClient, "upwardContractAmountRevision">,
  ids: string[],
  asOf: Date
) {
  return tx.upwardContractAmountRevision.findMany({
    where: { contractId: { in: ids }, status: "confirmed", effectiveAt: { lte: asOf } },
    orderBy: [{ effectiveAt: "desc" }, { confirmedAt: "desc" }, { id: "desc" }]
  });
}
