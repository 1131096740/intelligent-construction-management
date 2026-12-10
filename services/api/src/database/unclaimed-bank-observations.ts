import { Prisma, type VerifiedBankTransactionObservation } from "@prisma/client";

export type UnclaimedBankObservationClient = Pick<
  Prisma.TransactionClient,
  | "verifiedBankTransactionObservation"
  | "bankTransactionClaim"
  | "contractProxyBankClaim"
  | "contractBankEventClaim"
  | "companyTransferBankClaim"
> & {
  $queryRaw?: Prisma.TransactionClient["$queryRaw"];
};

const NOT_CLAIMED_SQL = Prisma.sql`
  NOT EXISTS (SELECT 1 FROM "BankTransactionClaim" c WHERE c."observationId" = o."id")
  AND NOT EXISTS (SELECT 1 FROM "ContractProxyBankClaim" c WHERE c."observationId" = o."id")
  AND NOT EXISTS (SELECT 1 FROM "ContractBankEventClaim" c WHERE c."observationId" = o."id")
  AND NOT EXISTS (SELECT 1 FROM "CompanyTransferBankClaim" c WHERE c."observationId" = o."id")
`;

/**
 * Loads unclaimed `VerifiedBankTransactionObservation` rows using indexed SQL
 * `NOT EXISTS` anti-joins across all 4 bank-claim tables, avoiding the
 * unbounded 4-table `NOT IN (...)` 32,767 PostgreSQL parameter limit crash.
 */
export async function findUnclaimedBankObservationsByIds(
  db: UnclaimedBankObservationClient,
  rawIds: readonly string[]
): Promise<VerifiedBankTransactionObservation[]> {
  const ids = Array.from(new Set(rawIds.filter(Boolean)));
  if (!ids.length) return [];

  if (typeof db.$queryRaw === "function") {
    return db.$queryRaw<VerifiedBankTransactionObservation[]>(Prisma.sql`
      SELECT o.*
      FROM "VerifiedBankTransactionObservation" o
      WHERE o."id" IN (${Prisma.join(ids)})
        AND ${NOT_CLAIMED_SQL}
      ORDER BY o."occurredAt" DESC
    `);
  }

  const [bankClaims, proxyClaims, eventClaims, transferClaims] = await Promise.all([
    db.bankTransactionClaim.findMany({ where: { observationId: { in: ids } }, select: { observationId: true } }),
    db.contractProxyBankClaim.findMany({ where: { observationId: { in: ids } }, select: { observationId: true } }),
    db.contractBankEventClaim.findMany({ where: { observationId: { in: ids } }, select: { observationId: true } }),
    db.companyTransferBankClaim.findMany({ where: { observationId: { in: ids } }, select: { observationId: true } })
  ]);
  const claimedIds = new Set([
    ...bankClaims.map((c) => c.observationId),
    ...proxyClaims.map((c) => c.observationId),
    ...eventClaims.map((c) => c.observationId),
    ...transferClaims.map((c) => c.observationId)
  ]);
  const remainingIds = ids.filter((id) => !claimedIds.has(id));
  if (!remainingIds.length) return [];
  return db.verifiedBankTransactionObservation.findMany({
    where: { id: { in: remainingIds } },
    orderBy: { occurredAt: "desc" }
  });
}

export async function findUnclaimedBankObservationsForProject(
  db: UnclaimedBankObservationClient,
  options: {
    projectId: string;
    holderCompanyEntityIds: readonly string[];
    take: number;
    fallbackProjectWhere?: () => Promise<Prisma.VerifiedBankTransactionObservationWhereInput>;
  }
): Promise<VerifiedBankTransactionObservation[]> {
  const companyIds = Array.from(new Set(options.holderCompanyEntityIds.filter(Boolean)));
  if (!companyIds.length) return [];

  if (typeof db.$queryRaw === "function") {
    return db.$queryRaw<VerifiedBankTransactionObservation[]>(Prisma.sql`
      SELECT o.*
      FROM "VerifiedBankTransactionObservation" o
      WHERE o."holderCompanyEntityId" IN (${Prisma.join(companyIds)})
        AND (
          o."transactionSourceType" <> 'contract_bank_verification'
          OR EXISTS (
            SELECT 1 FROM "ContractBankVerificationRequest" req
            WHERE req."id" = o."transactionSourceId"
              AND req."projectId" = ${options.projectId}
              AND req."status" = 'confirmed'
          )
        )
        AND ${NOT_CLAIMED_SQL}
      ORDER BY o."occurredAt" DESC
      LIMIT ${options.take}
    `);
  }

  const projectWhere = options.fallbackProjectWhere
    ? await options.fallbackProjectWhere()
    : {};
  const [bankClaims, proxyClaims, eventClaims, transferClaims] = await Promise.all([
    db.bankTransactionClaim.findMany({ select: { observationId: true } }),
    db.contractProxyBankClaim.findMany({ select: { observationId: true } }),
    db.contractBankEventClaim.findMany({ select: { observationId: true } }),
    db.companyTransferBankClaim.findMany({ select: { observationId: true } })
  ]);
  const claimedIds = Array.from(
    new Set([
      ...bankClaims.map((c) => c.observationId),
      ...proxyClaims.map((c) => c.observationId),
      ...eventClaims.map((c) => c.observationId),
      ...transferClaims.map((c) => c.observationId)
    ])
  );
  return db.verifiedBankTransactionObservation.findMany({
    where: {
      ...projectWhere,
      holderCompanyEntityId: { in: companyIds },
      ...(claimedIds.length ? { id: { notIn: claimedIds } } : {})
    },
    orderBy: { occurredAt: "desc" },
    take: options.take
  });
}

export async function findUnclaimedBankObservationsByDirection(
  db: UnclaimedBankObservationClient,
  direction: "inflow" | "outflow" | undefined,
  take: number
): Promise<VerifiedBankTransactionObservation[]> {
  if (typeof db.$queryRaw === "function") {
    return db.$queryRaw<VerifiedBankTransactionObservation[]>(Prisma.sql`
      SELECT o.*
      FROM "VerifiedBankTransactionObservation" o
      WHERE ${NOT_CLAIMED_SQL}
        ${direction ? Prisma.sql`AND o."direction" = ${direction}` : Prisma.empty}
      ORDER BY o."occurredAt" DESC, o."id" ASC
      LIMIT ${take}
    `);
  }

  const [transferClaims, eventClaims, bankClaims, proxyClaims] = await Promise.all([
    db.companyTransferBankClaim.findMany({ select: { observationId: true } }),
    db.contractBankEventClaim.findMany({ select: { observationId: true } }),
    db.bankTransactionClaim.findMany({ select: { observationId: true } }),
    db.contractProxyBankClaim.findMany({ select: { observationId: true } })
  ]);
  const claimedIds = [
    ...transferClaims.map((c) => c.observationId),
    ...eventClaims.map((c) => c.observationId),
    ...bankClaims.map((c) => c.observationId),
    ...proxyClaims.map((c) => c.observationId)
  ];
  return db.verifiedBankTransactionObservation.findMany({
    where: {
      id: { notIn: claimedIds },
      ...(direction ? { direction } : {})
    },
    orderBy: [{ occurredAt: "desc" }, { id: "asc" }],
    take
  });
}
