import { Prisma } from "@prisma/client";
import { recordValue } from "../contract-html-document/contract-html-document.types";
import { SIMPLE_FORM_KEY } from "../contract-html-document/contract-simple-workbench.types";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import { formatMoneyCentsAsYuan } from "../money/decimal-money";
import {
  isBridgedChangeSupplementCarrier,
  readSimpleOriginalContractConvergence
} from "./contract-supplement-convergence";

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

export interface ContractSignedChangeRiskSource {
  contractId: string;
  baseVersionId?: string | null;
  sequenceNo?: number;
  amountDeltaYuan?: Prisma.Decimal | string | number | null;
  effectiveAmountYuan?: Prisma.Decimal | string | number | null;
}

interface ContractOwnerRiskInput {
  ownerContractAmounts?: bigint[];
  ownerContracts?: OwnerContractRiskSource[];
  ownerContractSupplements?: OwnerContractSupplementRiskSource[];
  downstreamVersions: Array<{
    id?: string;
    contractId: string;
    status?: string | null;
    contractTypeKey?: string | null;
    amountCents: bigint;
    amountYuan?: Prisma.Decimal | string | number | null;
    numericProtocolVersion?: number | null;
    signingSubjectType: string;
    amountLimitType?: string | null;
    draftData?: Prisma.JsonValue;
  }>;
  signedChanges?: ContractSignedChangeRiskSource[];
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
  contractSignedChange?: {
    findMany?: Prisma.TransactionClient["contractSignedChange"]["findMany"];
  };
};

function decimalYuanToCents(value: Prisma.Decimal | string | number | null | undefined): bigint {
  if (value === null || value === undefined) return 0n;
  const dec = value instanceof Prisma.Decimal ? value : new Prisma.Decimal(String(value));
  return BigInt(dec.mul(100).toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP).toFixed(0));
}

function isDecreaseOrUnchangedSupplementCarrier(version: {
  contractTypeKey?: string | null;
  draftData?: Prisma.JsonValue;
}): boolean {
  const simpleForm = recordValue(recordValue(version.draftData)[SIMPLE_FORM_KEY]);
  const isSupplement =
    version.contractTypeKey === "change_supplement" ||
    simpleForm.contractTypeKey === "change_supplement";
  if (!isSupplement) return false;
  if (simpleForm.changeDirection === "decrease" || simpleForm.changeDirection === "unchanged") {
    return true;
  }
  const deltaRaw =
    typeof simpleForm.changeAmountDeltaYuan === "string"
      ? simpleForm.changeAmountDeltaYuan.trim()
      : "";
  if (deltaRaw.startsWith("-")) return true;
  return false;
}

function resolveDownstreamVersionBaseAmountCents(version: {
  amountCents: bigint;
  amountYuan?: Prisma.Decimal | string | number | null;
  numericProtocolVersion?: number | null;
}): bigint {
  if (version.numericProtocolVersion === 2) {
    return version.amountYuan === null || version.amountYuan === undefined
      ? 0n
      : decimalYuanToCents(version.amountYuan);
  }
  return version.amountCents;
}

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

  const signedChangesByKey = new Map<string, ContractSignedChangeRiskSource[]>();
  for (const change of input.signedChanges ?? []) {
    const key = change.baseVersionId
      ? `${change.contractId}:${change.baseVersionId}`
      : `${change.contractId}:*`;
    const list = signedChangesByKey.get(key) ?? [];
    list.push(change);
    signedChangesByKey.set(key, list);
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
    // 已收敛并入原合同的变更补充协议载体，其增减额已反映在原合同的 ContractSignedChange 中，严禁重复计入。
    if (
      isBridgedChangeSupplementCarrier(
        { contractTypeKey: version.contractTypeKey ?? "change_supplement" },
        { draftData: version.draftData, status: version.status }
      ) &&
      (version.contractTypeKey === undefined ||
        version.contractTypeKey === "change_supplement" ||
        Boolean(readSimpleOriginalContractConvergence(version.draftData)?.signedChangeId))
    ) {
      continue;
    }
    // 减项或金额不变的补充协议载体以正数存储变动绝对值，绝不可反被正加进下游合同敞口。
    if (isDecreaseOrUnchangedSupplementCarrier(version)) {
      continue;
    }
    const isVersionUncapped =
      version.amountLimitType === "unlimited" ||
      version.amountLimitType === "uncapped" ||
      (version.numericProtocolVersion === 2 &&
        (version.amountYuan === null || version.amountYuan === undefined));
    if (isVersionUncapped) {
      uncappedDownstreamContractIds.add(version.contractId);
    }
    let versionEffectiveAmountCents = isVersionUncapped
      ? 0n
      : resolveDownstreamVersionBaseAmountCents(version);
    const matchingChanges = [
      ...(version.id ? (signedChangesByKey.get(`${version.contractId}:${version.id}`) ?? []) : []),
      ...(signedChangesByKey.get(`${version.contractId}:*`) ?? [])
    ].sort((a, b) => (a.sequenceNo ?? 0) - (b.sequenceNo ?? 0));
    if (!isVersionUncapped && matchingChanges.length > 0) {
      for (const change of matchingChanges) {
        if (change.effectiveAmountYuan !== null && change.effectiveAmountYuan !== undefined) {
          versionEffectiveAmountCents = decimalYuanToCents(change.effectiveAmountYuan);
        } else {
          versionEffectiveAmountCents += decimalYuanToCents(change.amountDeltaYuan);
        }
      }
      if (versionEffectiveAmountCents < 0n) {
        versionEffectiveAmountCents = 0n;
      }
    }
    const current = maximumDownstreamAmountByContract.get(version.contractId) ?? 0n;
    if (versionEffectiveAmountCents > current) {
      maximumDownstreamAmountByContract.set(version.contractId, versionEffectiveAmountCents);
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
        select: { id: true, contractTypeKey: true }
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
              status: {
                in: [
                  "in_approval",
                  "approved_pending_archive",
                  "seal_approved_pending_archive",
                  "pending_archive_confirm"
                ]
              },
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
  const contractTypeById = new Map(
    projectContracts.map((contract) => [
      contract.id,
      (contract as { contractTypeKey?: string | null }).contractTypeKey ?? null
    ])
  );
  const [downstreamVersions, signedChanges] = contractIds.length
    ? await Promise.all([
        tx.contractVersion.findMany({
          where: {
            contractId: { in: contractIds },
            signingSubjectType: { in: [...DOWNSTREAM_CONTRACT_SIGNING_SUBJECT_TYPES] },
            status: { in: [...DOWNSTREAM_CONTRACT_OCCUPANCY_STATUSES] }
          },
          select: {
            id: true,
            contractId: true,
            status: true,
            amountCents: true,
            amountYuan: true,
            numericProtocolVersion: true,
            signingSubjectType: true,
            amountLimitType: true,
            draftData: true
          }
        }),
        typeof tx.contractSignedChange?.findMany === "function"
          ? tx.contractSignedChange.findMany({
              where: {
                contractId: { in: contractIds },
                status: "approved"
              },
              orderBy: [{ sequenceNo: "asc" }],
              select: {
                contractId: true,
                baseVersionId: true,
                sequenceNo: true,
                amountDeltaYuan: true,
                effectiveAmountYuan: true
              }
            })
          : Promise.resolve([])
      ])
    : [[], []];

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
    downstreamVersions: downstreamVersions.map((version) => ({
      ...version,
      contractTypeKey: contractTypeById.get(version.contractId) ?? null
    })),
    signedChanges,
    affiliateContractFacts: affiliateFacts,
    additionalDownstreamAmountCents:
      pendingOutsideTotal + (options?.additionalDownstreamAmountCents ?? 0n),
    additionalUncappedDownstreamCount: pendingOutsideUncappedCount
  });
}
