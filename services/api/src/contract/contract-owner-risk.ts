import type { Prisma } from "@prisma/client";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";

export const DOWNSTREAM_CONTRACT_OCCUPANCY_STATUSES = [
  "in_approval",
  "approved_pending_seal",
  "in_seal",
  "seal_approved_pending_archive",
  "pending_archive_confirm",
  "effective"
] as const;

export const DOWNSTREAM_CONTRACT_SIGNING_SUBJECT_TYPES = [
  "our_company",
  "affiliate"
] as const;

export type ContractOwnerRiskStatus =
  | "clear"
  | "missing_owner_contract"
  | "exceeds_owner_contract"
  | "uncapped_owner_contract";

export interface ContractOwnerRisk {
  status: ContractOwnerRiskStatus;
  ownerContractAmountCents: bigint;
  downstreamContractAmountCents: bigint;
  excessAmountCents: bigint;
  uncappedDownstreamContractCount?: number;
}

export interface OwnerContractRiskSource {
  id?: string;
  amountNature?: string | null;
  amountCents: bigint | null;
  estimatedAmountCents?: bigint | null;
}

export interface OwnerContractSupplementRiskSource {
  ownerContractId: string;
  changeDirection: string;
  amountDeltaCents: bigint;
}

export interface AffiliateContractFactRiskSource {
  ledgerId: string;
  effectDirection: string;
  amountNature: string;
  amountCents: bigint | null;
}

interface ContractOwnerRiskInput {
  ownerContractAmounts?: bigint[];
  ownerContracts?: OwnerContractRiskSource[];
  ownerContractSupplements?: OwnerContractSupplementRiskSource[];
  downstreamVersions: Array<{
    contractId: string;
    amountCents: bigint;
    signingSubjectType: string;
    amountLimitType?: string | null;
    draftData?: Prisma.JsonValue;
  }>;
  affiliateContractFacts?: AffiliateContractFactRiskSource[];
  additionalDownstreamAmountCents?: bigint;
  additionalUncappedDownstreamCount?: number;
}

type ContractOwnerRiskClient = Pick<
  Prisma.TransactionClient,
  "projectOwnerContract" | "contract" | "contractVersion"
> & {
  projectOwnerContractSupplement?: {
    findMany?: Prisma.TransactionClient["projectOwnerContractSupplement"]["findMany"];
  };
  projectAffiliateContractFact?: {
    findMany?: Prisma.TransactionClient["projectAffiliateContractFact"]["findMany"];
  };
  externalContractApplication?: {
    findMany?: Prisma.TransactionClient["externalContractApplication"]["findMany"];
  };
};

export function calculateContractOwnerRisk(
  input: ContractOwnerRiskInput
): ContractOwnerRisk {
  const supplementDeltaByOwnerId = new Map<string, bigint>();
  for (const supplement of input.ownerContractSupplements ?? []) {
    const signedDelta =
      supplement.changeDirection === "decrease"
        ? -supplement.amountDeltaCents
        : supplement.changeDirection === "increase"
          ? supplement.amountDeltaCents
          : 0n;
    supplementDeltaByOwnerId.set(
      supplement.ownerContractId,
      (supplementDeltaByOwnerId.get(supplement.ownerContractId) ?? 0n) + signedDelta
    );
  }

  let ownerContractCount = 0;
  let ownerContractAmountCents = 0n;
  if (input.ownerContracts) {
    ownerContractCount = input.ownerContracts.length;
    for (const contract of input.ownerContracts) {
      const baseAmount =
        contract.amountNature === "uncapped"
          ? (contract.estimatedAmountCents ?? 0n)
          : (contract.amountCents ?? 0n);
      const delta = contract.id ? (supplementDeltaByOwnerId.get(contract.id) ?? 0n) : 0n;
      const effectiveAmount = baseAmount + delta;
      if (effectiveAmount > 0n) {
        ownerContractAmountCents += effectiveAmount;
      }
    }
  } else if (input.ownerContractAmounts) {
    ownerContractCount = input.ownerContractAmounts.length;
    ownerContractAmountCents = input.ownerContractAmounts.reduce(
      (total, amount) => total + amount,
      0n
    );
  }

  const maximumDownstreamAmountByContract = new Map<string, bigint>();
  const uncappedDownstreamContractIds = new Set<string>();
  for (const version of input.downstreamVersions) {
    if (
      (version.signingSubjectType &&
        version.signingSubjectType !== "our_company" &&
        version.signingSubjectType !== "affiliate") ||
      isHistoricalUpwardDraft(version.draftData ?? null)
    ) {
      continue;
    }
    if (version.amountLimitType === "unlimited" || version.amountLimitType === "uncapped") {
      uncappedDownstreamContractIds.add(version.contractId);
    }
    const current = maximumDownstreamAmountByContract.get(version.contractId) ?? 0n;
    if (version.amountCents > current) {
      maximumDownstreamAmountByContract.set(version.contractId, version.amountCents);
    }
  }
  for (const [contractId, amount] of maximumDownstreamAmountByContract.entries()) {
    if (amount > 0n) {
      uncappedDownstreamContractIds.delete(contractId);
    }
  }
  const versionDownstreamTotal = Array.from(
    maximumDownstreamAmountByContract.values()
  ).reduce((total, amount) => total + amount, 0n);

  const affiliateLedgerTotals = new Map<string, bigint>();
  const affiliateUncappedLedgerIds = new Set<string>();
  for (const fact of input.affiliateContractFacts ?? []) {
    if (fact.amountNature === "uncapped") {
      affiliateUncappedLedgerIds.add(fact.ledgerId);
      continue;
    }
    if (fact.amountNature !== "fixed" || fact.amountCents === null) continue;
    const signed = fact.effectDirection === "decrease" ? -fact.amountCents : fact.amountCents;
    affiliateLedgerTotals.set(
      fact.ledgerId,
      (affiliateLedgerTotals.get(fact.ledgerId) ?? 0n) + signed
    );
  }
  for (const [ledgerId, amount] of affiliateLedgerTotals.entries()) {
    if (amount > 0n) {
      affiliateUncappedLedgerIds.delete(ledgerId);
    }
  }
  const affiliateFactTotal = Array.from(affiliateLedgerTotals.values()).reduce(
    (total, amount) => (amount > 0n ? total + amount : total),
    0n
  );

  const extraDownstream =
    input.additionalDownstreamAmountCents && input.additionalDownstreamAmountCents > 0n
      ? input.additionalDownstreamAmountCents
      : 0n;
  const uncappedDownstreamContractCount =
    uncappedDownstreamContractIds.size +
    affiliateUncappedLedgerIds.size +
    Math.max(0, input.additionalUncappedDownstreamCount ?? 0);
  const uncappedMeta =
    uncappedDownstreamContractCount > 0 ? { uncappedDownstreamContractCount } : {};

  const downstreamContractAmountCents =
    versionDownstreamTotal + affiliateFactTotal + extraDownstream;

  if (ownerContractCount === 0) {
    return {
      status: "missing_owner_contract",
      ownerContractAmountCents: 0n,
      downstreamContractAmountCents,
      excessAmountCents: downstreamContractAmountCents,
      ...uncappedMeta
    };
  }

  if (ownerContractAmountCents <= 0n) {
    return {
      status: "uncapped_owner_contract",
      ownerContractAmountCents: 0n,
      downstreamContractAmountCents,
      excessAmountCents: 0n,
      ...uncappedMeta
    };
  }

  const excessAmountCents = downstreamContractAmountCents - ownerContractAmountCents;
  return {
    status: excessAmountCents > 0n ? "exceeds_owner_contract" : "clear",
    ownerContractAmountCents,
    downstreamContractAmountCents,
    excessAmountCents: excessAmountCents > 0n ? excessAmountCents : 0n,
    ...uncappedMeta
  };
}

export function formatContractOwnerRiskMessage(risk: ContractOwnerRisk): string {
  const base =
    risk.status === "clear"
      ? "我方对下合同累计金额未超过业主主合同有效金额。"
      : risk.status === "uncapped_owner_contract"
        ? "项目已登记生效业主主合同（无固定总价），当前下游合同累计金额供审批参考。"
        : risk.status === "missing_owner_contract"
          ? "项目尚未登记生效业主主合同，本次合同终审必须显式确认风险。"
          : `我方对下合同累计金额已超过业主主合同有效金额 ${formatMoneyCentsAsYuan(
              risk.excessAmountCents
            )} 元，本次合同终审必须显式确认风险。`;
  const uncappedCount = risk.uncappedDownstreamContractCount ?? 0;
  if (uncappedCount > 0) {
    return `${base}本合同/本项目含 ${uncappedCount} 份无固定总价敞口合同，请审批人重点核对单价及后续实际结算规模。`;
  }
  return base;
}

export async function loadContractOwnerRisk(
  tx: ContractOwnerRiskClient,
  projectId: string,
  options?: { additionalDownstreamAmountCents?: bigint; excludeExternalApplicationId?: string }
): Promise<ContractOwnerRisk> {
  const [ownerContracts, projectContracts, ownerSupplements, affiliateFacts, pendingOutsideApps] =
    await Promise.all([
      tx.projectOwnerContract.findMany({
        where: { projectId, status: "effective", voidedAt: null },
        select: {
          id: true,
          amountNature: true,
          amountCents: true,
          estimatedAmountCents: true
        }
      }),
      tx.contract.findMany({
        where: { projectId, voidedAt: null },
        select: { id: true }
      }),
      typeof tx.projectOwnerContractSupplement?.findMany === "function"
        ? tx.projectOwnerContractSupplement.findMany({
            where: { projectId, status: "effective", voidedAt: null },
            select: {
              ownerContractId: true,
              changeDirection: true,
              amountDeltaCents: true
            }
          })
        : Promise.resolve([]),
      typeof tx.projectAffiliateContractFact?.findMany === "function"
        ? tx.projectAffiliateContractFact.findMany({
            where: { projectId, status: "confirmed" },
            select: {
              ledgerId: true,
              effectDirection: true,
              amountNature: true,
              amountCents: true
            }
          })
        : Promise.resolve([]),
      typeof tx.externalContractApplication?.findMany === "function"
        ? tx.externalContractApplication.findMany({
            where: {
              projectId,
              applicationType: "outside",
              materializedAffiliateFactId: null,
              status: { in: ["in_approval", "seal_approved_pending_archive", "pending_archive_confirm"] },
              ...(options?.excludeExternalApplicationId
                ? { id: { not: options.excludeExternalApplicationId } }
                : {})
            },
            select: {
              amountNature: true,
              amountCents: true
            }
          })
        : Promise.resolve([])
    ]);

  const contractIds = projectContracts.map((contract) => contract.id);
  const downstreamVersions = contractIds.length
    ? await tx.contractVersion.findMany({
        where: {
          contractId: { in: contractIds },
          signingSubjectType: { in: [...DOWNSTREAM_CONTRACT_SIGNING_SUBJECT_TYPES] },
          status: { in: [...DOWNSTREAM_CONTRACT_OCCUPANCY_STATUSES] }
        },
        select: {
          contractId: true,
          amountCents: true,
          signingSubjectType: true,
          amountLimitType: true,
          draftData: true
        }
      })
    : [];

  const pendingOutsideTotal = pendingOutsideApps.reduce(
    (sum, item) =>
      item.amountNature === "fixed" && item.amountCents && item.amountCents > 0n
        ? sum + item.amountCents
        : sum,
    0n
  );
  const pendingOutsideUncappedCount = pendingOutsideApps.filter(
    (item) => item.amountNature === "uncapped"
  ).length;

  return calculateContractOwnerRisk({
    ownerContracts: ownerContracts.map((contract) => ({
      id: contract.id,
      amountNature: contract.amountNature ?? "fixed",
      amountCents: contract.amountCents,
      estimatedAmountCents: contract.estimatedAmountCents ?? null
    })),
    ownerContractSupplements: ownerSupplements,
    downstreamVersions,
    affiliateContractFacts: affiliateFacts,
    additionalDownstreamAmountCents:
      pendingOutsideTotal + (options?.additionalDownstreamAmountCents ?? 0n),
    additionalUncappedDownstreamCount: pendingOutsideUncappedCount
  });
}
