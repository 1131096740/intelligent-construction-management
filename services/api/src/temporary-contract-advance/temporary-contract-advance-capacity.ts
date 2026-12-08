import type { Prisma } from "@prisma/client";

type ConversionQueryClient = {
  temporaryContractAdvanceContractConversion?: {
    findMany?: Prisma.TransactionClient["temporaryContractAdvanceContractConversion"]["findMany"];
  };
};

/**
 * 读取已通过「待补合同暂付款 → 补签合同转挂」绑定到指定合同的实付预付款总额（单位：分）。
 *
 * 与 loadContractProxyPaidSafely 保持同一窄客户端兜底策略：
 * 在未配置该表的历史单测桩上安全返回 0n，真实 Prisma 客户端上精确汇总全部不可变转挂记录。
 */
export async function loadConvertedTemporaryAdvanceForContract(
  tx: ConversionQueryClient,
  contractId: string
): Promise<bigint> {
  const findMany = tx.temporaryContractAdvanceContractConversion?.findMany;
  if (typeof findMany !== "function") {
    return 0n;
  }
  const rows = await findMany({
    where: { contractId },
    select: { amountCents: true }
  });
  return rows.reduce((sum, row) => sum + row.amountCents, 0n);
}

export interface ConvertedTemporaryAdvanceContractRecord {
  conversionId: string;
  temporaryAdvanceId: string;
  temporaryAdvanceCode: string;
  amountCents: bigint;
  note: string;
  convertedAt: Date;
  originalPaidAt: Date | null;
  voucherFileId: string | null;
  payeeNameSnapshot: string;
}

export async function loadConvertedTemporaryAdvancesForContractDetail(
  tx: ConversionQueryClient,
  contractId: string
): Promise<ConvertedTemporaryAdvanceContractRecord[]> {
  const findMany = tx.temporaryContractAdvanceContractConversion?.findMany;
  if (typeof findMany !== "function") {
    return [];
  }
  const rows = await findMany({
    where: { contractId },
    orderBy: [{ convertedAt: "desc" }, { id: "desc" }],
    include: {
      advance: {
        select: {
          id: true,
          code: true,
          payeeNameSnapshot: true,
          executions: {
            orderBy: [{ paidAt: "asc" }, { createdAt: "asc" }],
            take: 1,
            select: { paidAt: true, voucherFileId: true }
          }
        }
      }
    }
  });
  return rows.map((row) => ({
    conversionId: row.id,
    temporaryAdvanceId: row.temporaryAdvanceId,
    temporaryAdvanceCode: row.advance.code,
    amountCents: row.amountCents,
    note: row.note,
    convertedAt: row.convertedAt,
    originalPaidAt: row.advance.executions[0]?.paidAt ?? null,
    voucherFileId: row.advance.executions[0]?.voucherFileId ?? null,
    payeeNameSnapshot: row.advance.payeeNameSnapshot
  }));
}
