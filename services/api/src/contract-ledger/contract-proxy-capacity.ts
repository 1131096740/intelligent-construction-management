import { Prisma } from "@prisma/client";

export interface ContractProxyExecutionLiteRow {
  id?: string;
  entryKind: string;
  amountCents: bigint;
  sourceRef: string;
  frozenSource: unknown;
  occurredAt?: Date;
  createdAt?: Date;
  reason?: string | null;
}

export function allocatedProxyAmount(
  row: { sourceRef: string; amountCents: bigint; frozenSource: unknown },
  sourceRef: string
) {
  const source = row.frozenSource as {
    allocations?: Array<{ sourceRef: string; amountCents: string }>;
  };
  return source?.allocations
    ? source.allocations
        .filter((a) => a.sourceRef === sourceRef)
        .reduce((s, a) => s + BigInt(a.amountCents), 0n)
    : row.sourceRef === sourceRef
      ? row.amountCents
      : 0n;
}

export function allocatedProxyAmountForRefs(
  row: { sourceRef: string; amountCents: bigint; frozenSource: unknown },
  sourceRefs: readonly string[]
): bigint {
  const uniqueRefs = [...new Set(sourceRefs.filter(Boolean))];
  if (!uniqueRefs.length) return 0n;
  const source = row.frozenSource as {
    allocations?: Array<{ sourceRef: string; amountCents: string }>;
  };
  if (source?.allocations) {
    const refSet = new Set(uniqueRefs);
    return source.allocations
      .filter((a) => refSet.has(a.sourceRef))
      .reduce((s, a) => s + BigInt(a.amountCents), 0n);
  }
  return uniqueRefs.includes(row.sourceRef) ? row.amountCents : 0n;
}

export async function loadContractProxyExecutionsForSourceRefs(
  tx: Prisma.TransactionClient,
  rawSourceRefs: readonly string[],
  options: {
    includePending?: boolean;
    unlinkedOnly?: boolean;
    cutoffEnd?: Date;
  } = {}
): Promise<ContractProxyExecutionLiteRow[]> {
  const sourceRefs = [...new Set(rawSourceRefs.filter(Boolean))];
  if (!sourceRefs.length) return [];
  const client = (tx as unknown as {
    contractProxyExecution?: {
      findMany?: Prisma.TransactionClient["contractProxyExecution"]["findMany"];
    };
  }).contractProxyExecution;
  if (typeof client?.findMany !== "function") return [];

  const includePending = options.includePending === true;
  const unlinkedOnly = options.unlinkedOnly === true;
  const rows = await client.findMany({
    where: {
      AND: [
        {
          OR: sourceRefs.flatMap((sourceRef) => [
            { sourceRef },
            { frozenSource: { path: ["sourceRefs"], array_contains: [sourceRef] } }
          ])
        },
        {
          OR: [
            {
              entryKind: "payment",
              status: { in: includePending ? ["pending_confirm", "confirmed"] : ["confirmed"] }
            },
            { entryKind: "refund", status: "confirmed" }
          ]
        },
        ...(unlinkedOnly ? [{ paymentRequestId: null }] : []),
        ...(options.cutoffEnd ? [{ occurredAt: { lte: options.cutoffEnd } }] : [])
      ]
    },
    select: {
      id: true,
      entryKind: true,
      amountCents: true,
      sourceRef: true,
      frozenSource: true,
      occurredAt: true,
      createdAt: true,
      reason: true
    }
  });
  return rows;
}

export async function contractProxyPaid(
  tx: Prisma.TransactionClient,
  sourceRef: string,
  includePending = false,
  unlinkedOnly = false
) {
  const rows = await loadContractProxyExecutionsForSourceRefs(tx, [sourceRef], {
    includePending,
    unlinkedOnly
  });
  return rows.reduce(
    (sum, r) => sum + (r.entryKind === "refund" ? -1n : 1n) * allocatedProxyAmount(r, sourceRef),
    0n
  );
}

export async function contractProxyPaidForContract(
  tx: Prisma.TransactionClient,
  contractId: string
) {
  const client = tx as unknown as {
    settlement?: { findMany?: Prisma.TransactionClient["settlement"]["findMany"] };
    signedContractSettlement?: {
      findMany?: Prisma.TransactionClient["signedContractSettlement"]["findMany"];
    };
    contractVersion?: { findMany?: Prisma.TransactionClient["contractVersion"]["findMany"] };
  };
  const [settlements, signedSettlements, versions] = await Promise.all([
    typeof client.settlement?.findMany === "function"
      ? client.settlement.findMany({ where: { contractId }, select: { id: true } })
      : Promise.resolve([]),
    typeof client.signedContractSettlement?.findMany === "function"
      ? client.signedContractSettlement.findMany({
          where: { contractId },
          select: { id: true }
        })
      : Promise.resolve([]),
    typeof client.contractVersion?.findMany === "function"
      ? client.contractVersion.findMany({
          where: { contractId },
          select: { id: true }
        })
      : Promise.resolve([])
  ]);

  const sourceRefs = [
    `contract:${contractId}`,
    ...versions.map((v) => `contract_version:${v.id}`),
    ...settlements.map((s) => `settlement:${s.id}`),
    ...signedSettlements.map((ss) => `signed_settlement:${ss.id}`)
  ];
  const rows = await loadContractProxyExecutionsForSourceRefs(tx, sourceRefs, {
    includePending: false,
    unlinkedOnly: true
  });
  return rows.reduce(
    (sum, r) =>
      sum + (r.entryKind === "refund" ? -1n : 1n) * allocatedProxyAmountForRefs(r, sourceRefs),
    0n
  );
}

export async function proxyRepaymentCompanyCash(tx:Prisma.TransactionClient,projectId:string){
 const canUseSqlPushdown =
   typeof tx.$queryRaw === "function" &&
   typeof (tx.contractProxyExecution as unknown as { aggregate?: unknown })?.aggregate === "function";
 if (canUseSqlPushdown) {
   const [row] = await tx.$queryRaw<Array<{ amount: bigint }>>(Prisma.sql`
     SELECT COALESCE(SUM("amountCents"), 0)::bigint AS amount
     FROM "ContractProxyExecution"
     WHERE "projectId" = ${projectId}
       AND "status" = 'confirmed'
       AND "entryKind" = 'repayment'
       AND "frozenSource" -> 'debtor' ->> 'kind' = 'construction_enterprise'
       AND "frozenSource" -> 'actualPayer' ->> 'kind' = 'participating_company'
   `);
   return row?.amount ?? 0n;
 }
 const rows=await tx.contractProxyExecution.findMany({where:{projectId,status:"confirmed",entryKind:"repayment"},select:{amountCents:true,frozenSource:true}});
 return rows.reduce((sum,row)=>{const source=row.frozenSource as unknown as {debtor:{kind:string};actualPayer:{kind:string}};return sum+(source.debtor.kind==="construction_enterprise"&&source.actualPayer.kind==="participating_company"?row.amountCents:0n);},0n);
}
