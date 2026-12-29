import { ConflictException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { companyTransferProjectCash } from "../company-transfer/company-transfer.balance";
import { proxyRepaymentCompanyCash } from "../contract-ledger/contract-proxy-capacity";
import { dbMoneyToBigInt } from "../money/decimal-money";

export interface ProjectOwnCashCoverage {
  projectCashSourceAmountCents: bigint;
}

export interface ProjectOwnCashUpstreamRemittance {
  amountCents: bigint;
  effectDirection: string;
}

export function assertProjectOwnCashNonNegative(input: {
  transferAndProxyRepaymentCashCents: bigint;
  upstreamRemittances: ReadonlyArray<ProjectOwnCashUpstreamRemittance>;
}): ProjectOwnCashCoverage {
  const projectCashSourceAmountCents =
    dbMoneyToBigInt(
      input.transferAndProxyRepaymentCashCents,
      "项目自有资金到账"
    ) +
    input.upstreamRemittances.reduce((total, fact) => {
      if (
        fact.effectDirection !== "increase" &&
        fact.effectDirection !== "decrease"
      ) {
        throw new ConflictException("项目上游收款入账方向无效");
      }
      return (
        total +
        (fact.effectDirection === "decrease" ? -1n : 1n) *
          dbMoneyToBigInt(fact.amountCents, "项目上游收款入账")
      );
    }, 0n);
  if (projectCashSourceAmountCents < 0n) {
    throw new ConflictException(
      "项目自有资金到账净额不能为负，请先核对资金事实"
    );
  }
  return { projectCashSourceAmountCents };
}

export async function assertPersistedProjectOwnCashNonNegative(
  tx: Prisma.TransactionClient,
  projectId: string
): Promise<ProjectOwnCashCoverage> {
  const remittanceWhere = {
    projectId,
    factType: {
      in: ["affiliate_remittance_to_company", "owner_payment_to_company"]
    },
    status: "confirmed"
  };
  const remittanceDelegate = tx.projectUpstreamFundFact as unknown as {
    groupBy?: (args: {
      by: ["effectDirection"];
      where: typeof remittanceWhere;
      _sum: { amountCents: true };
      _min: { amountCents: true };
    }) => Promise<
      Array<{
        effectDirection: string;
        _sum: { amountCents: bigint | null };
        _min: { amountCents: bigint | null };
      }>
    >;
    findMany: typeof tx.projectUpstreamFundFact.findMany;
  };

  const [upstreamRemittances, proxyRepayments, transferCash] =
    await Promise.all([
      typeof remittanceDelegate?.groupBy === "function"
        ? remittanceDelegate
            .groupBy({
              by: ["effectDirection"],
              where: remittanceWhere,
              _sum: { amountCents: true },
              _min: { amountCents: true }
            })
            .then((groups) =>
              groups.map((group) => {
                if (
                  group._min.amountCents !== null &&
                  group._min.amountCents < 0n
                ) {
                  throw new ConflictException("项目上游收款入账金额无效");
                }
                return {
                  effectDirection: group.effectDirection,
                  amountCents: group._sum.amountCents ?? 0n
                };
              })
            )
        : remittanceDelegate.findMany({
            where: remittanceWhere,
            select: { amountCents: true, effectDirection: true }
          }),
      proxyRepaymentCompanyCash(tx, projectId),
      companyTransferProjectCash(tx, projectId)
    ]);

  return assertProjectOwnCashNonNegative({
    transferAndProxyRepaymentCashCents: proxyRepayments + transferCash,
    upstreamRemittances
  });
}
