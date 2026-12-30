import {
  downstreamContractRelationship,
  isSettlementRequiredContract,
  type ContractRelationship
} from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import {
  CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
  SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
  SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX,
  simpleTakeoverOpeningPaidSourceBusinessId
} from "../contract-takeover/contract-takeover-operating-source.adapter";
import { isHistoricalUpwardDraft } from "../contract-takeover/historical-upward-authority";
import type { ProjectionFactInput } from "./operating-projection.reducer";

const SIMPLE_TAKEOVER_SETTLEMENT_TYPE_KEYS = new Set([
  "material_purchase",
  "equipment_rental",
  "labor_subcontract",
  "professional_subcontract"
]);

export interface UncoveredHistoricalAdvanceTakeoverRow {
  takeoverId: string;
  projectId: string;
  contractId: string;
  contractVersionId: string;
  contractCode: string | null;
  contractName: string;
  counterparty: string;
  signingSubjectType: string;
  contractRelationship: Exclude<ContractRelationship, "upward" | "owner">;
  companyEntityIdSnapshot: string | null;
  companyEntityVersionId: string | null;
  affiliateAssignmentId: string | null;
  affiliateBusinessPartyVersionId: string | null;
  affiliateNameSnapshot: string | null;
  advancePaidCents: bigint;
  activatedAt: Date;
}

function isSimpleTakeoverDraft(draftData: Prisma.JsonValue | null | undefined): boolean {
  if (!draftData || typeof draftData !== "object" || Array.isArray(draftData)) {
    return false;
  }
  const simple = (draftData as Record<string, unknown>).simpleTakeover;
  return Boolean(
    simple &&
      typeof simple === "object" &&
      !Array.isArray(simple) &&
      (simple as Record<string, unknown>).entry === "simple_takeover"
  );
}

function parseSignedJsonMoney(value: unknown): bigint {
  if (typeof value === "string" && /^-?(?:0|[1-9]\d*)$/u.test(value.trim())) {
    return BigInt(value.trim());
  }
  return 0n;
}

/**
 * Extracts `takeoverId` covered by an existing confirmed `contract_takeover_historical_payment`
 * original OperatingFact so the Pre-Wave-3A zero-settlement pure-advance fallback never
 * double-counts once an OperatingFact is persisted or replayed.
 */
export function extractCoveredTakeoverIdFromFact(fact: {
  sourceType: string;
  sourceBusinessId: string;
  entryKind?: string | null;
  evidenceLevel?: string | null;
  sourceSnapshot?: unknown;
}): string | null {
  if (
    fact.sourceType !== CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE ||
    fact.evidenceLevel === "C"
  ) {
    return null;
  }
  if (fact.sourceBusinessId.startsWith(SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX)) {
    const id = fact.sourceBusinessId.slice(SIMPLE_TAKEOVER_OPENING_PAID_ID_PREFIX.length).trim();
    if (id) return id;
  }
  if (fact.entryKind === "original" && fact.sourceSnapshot && typeof fact.sourceSnapshot === "object" && !Array.isArray(fact.sourceSnapshot)) {
    const rawId = (fact.sourceSnapshot as Record<string, unknown>).takeoverId;
    if (typeof rawId === "string" && rawId.trim()) {
      return rawId.trim();
    }
  }
  return null;
}

/**
 * Zero-migration read-side fallback for Pre-Wave-3A confirmed simple takeover contracts
 * that had zero historical settlement (`historicalPaidCents = 0`, `historicalInitialSettlementId = null`)
 * and positive historical advance paid (`historicalAdvancePaidCents > 0`), for which
 * Pre-Wave-3A confirmation emitted zero `OperatingFact` rows.
 *
 * Strictly read-only, point-in-time consistent (`activatedAt <= min(cutoffAt, readAt)`),
 * idempotently skipped whenever a matching `OperatingFact` already exists, and does not
 * affect Layer 5 replay contracts.
 */
export async function loadUncoveredHistoricalAdvanceTakeovers(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  cutoffAt: Date,
  readAt: Date,
  coveredTakeoverIds: ReadonlySet<string>,
  coveredCorrectionIds?: ReadonlySet<string>
): Promise<UncoveredHistoricalAdvanceTakeoverRow[]> {
  if (!projectIds.length) return [];
  const client = tx as unknown as {
    contractTakeover?: Prisma.TransactionClient["contractTakeover"];
    contractVersion?: Prisma.TransactionClient["contractVersion"];
    contract?: Prisma.TransactionClient["contract"];
    contractTakeoverHistoricalPayment?: Prisma.TransactionClient["contractTakeoverHistoricalPayment"];
    contractTakeoverCorrection?: Prisma.TransactionClient["contractTakeoverCorrection"];
  };
  if (
    typeof client.contractTakeover?.findMany !== "function" ||
    typeof client.contractVersion?.findMany !== "function" ||
    typeof client.contract?.findMany !== "function"
  ) {
    return [];
  }

  const effectiveLimitAt = cutoffAt.getTime() < readAt.getTime() ? cutoffAt : readAt;
  const takeovers = await client.contractTakeover.findMany({
    where: {
      projectId: { in: [...projectIds] },
      takeoverStatus: "confirmed",
      activatedAt: { not: null, lte: effectiveLimitAt },
      historicalAdvancePaidCents: { gt: 0n },
      historicalPaidCents: 0n,
      historicalInitialSettlementId: null
    },
    select: {
      id: true,
      projectId: true,
      contractId: true,
      contractVersionId: true,
      activatedAt: true,
      historicalAdvancePaidCents: true
    },
    orderBy: [{ activatedAt: "asc" }, { id: "asc" }]
  });

  const uncovered = takeovers.filter(
    (row): row is (typeof takeovers)[number] & { activatedAt: Date } =>
      row.activatedAt !== null && !coveredTakeoverIds.has(row.id)
  );
  if (!uncovered.length) return [];

  const uncoveredIds = uncovered.map((row) => row.id);
  const versionIds = [...new Set(uncovered.map((row) => row.contractVersionId))];
  const contractIds = [...new Set(uncovered.map((row) => row.contractId))];

  const [versions, contracts, detailedPayments, corrections] = await Promise.all([
    client.contractVersion.findMany({
      where: { id: { in: versionIds } },
      select: {
        id: true,
        signingSubjectType: true,
        settlementMode: true,
        draftData: true,
        companyEntityIdSnapshot: true,
        companyEntityVersionId: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true
      }
    }),
    client.contract.findMany({
      where: { id: { in: contractIds } },
      select: {
        id: true,
        code: true,
        name: true,
        counterparty: true,
        contractTypeKey: true
      }
    }),
    typeof client.contractTakeoverHistoricalPayment?.findMany === "function"
      ? client.contractTakeoverHistoricalPayment.findMany({
          where: { takeoverId: { in: uncoveredIds }, status: "activated" },
          select: { takeoverId: true }
        })
      : Promise.resolve([]),
    typeof client.contractTakeoverCorrection?.findMany === "function"
      ? client.contractTakeoverCorrection.findMany({
          where: {
            takeoverId: { in: uncoveredIds },
            schemaVersion: 1,
            correctionType: SIMPLE_TAKEOVER_OPENING_PAID_CORRECTION_TYPE,
            status: "confirmed",
            appliedAt: { not: null }
          },
          select: {
            id: true,
            takeoverId: true,
            appliedAt: true,
            deltaSnapshot: true
          }
        })
      : Promise.resolve([])
  ]);

  const versionById = new Map(versions.map((v) => [v.id, v]));
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const detailedTakeoverIds = new Set(detailedPayments.map((p) => p.takeoverId));

  // Subtract advanceDeltaCents of confirmed corrections that either happened after readAt
  // (point-in-time consistency) or already have their own OperatingFact (no double counting).
  const subtractAdvanceByTakeoverId = new Map<string, bigint>();
  for (const corr of corrections) {
    if (!corr.appliedAt) continue;
    const afterReadAt = corr.appliedAt.getTime() > readAt.getTime();
    const alreadyBookedInFacts = Boolean(coveredCorrectionIds?.has(corr.id));
    if (!afterReadAt && !alreadyBookedInFacts) continue;
    const delta =
      corr.deltaSnapshot &&
      typeof corr.deltaSnapshot === "object" &&
      !Array.isArray(corr.deltaSnapshot)
        ? (corr.deltaSnapshot as Record<string, unknown>)
        : {};
    const advanceDelta = parseSignedJsonMoney(delta.advanceDeltaCents);
    if (advanceDelta !== 0n) {
      subtractAdvanceByTakeoverId.set(
        corr.takeoverId,
        (subtractAdvanceByTakeoverId.get(corr.takeoverId) ?? 0n) + advanceDelta
      );
    }
  }

  const results: UncoveredHistoricalAdvanceTakeoverRow[] = [];
  for (const row of uncovered) {
    if (detailedTakeoverIds.has(row.id)) continue;
    const version = versionById.get(row.contractVersionId);
    const contract = contractById.get(row.contractId);
    if (!version || !contract) continue;
    if (!isSimpleTakeoverDraft(version.draftData)) continue;
    if (isHistoricalUpwardDraft(version.draftData)) continue;

    const isSettlementContract =
      version.settlementMode !== undefined && version.settlementMode !== null
        ? isSettlementRequiredContract(contract.contractTypeKey, version.settlementMode)
        : SIMPLE_TAKEOVER_SETTLEMENT_TYPE_KEYS.has(contract.contractTypeKey ?? "");
    if (!isSettlementContract) continue;

    const derived = downstreamContractRelationship({
      signingSubjectType: version.signingSubjectType,
      companyEntityIdSnapshot: version.companyEntityIdSnapshot,
      companyEntityVersionId: version.companyEntityVersionId,
      affiliateAssignmentId: version.affiliateAssignmentId,
      affiliateBusinessPartyVersionId: version.affiliateBusinessPartyVersionId,
      draftData: version.draftData
    });
    if (derived === "upward" || derived === "owner") continue;
    const contractRelationship: Exclude<ContractRelationship, "upward" | "owner"> =
      derived !== "unclassified"
        ? derived
        : version.signingSubjectType === "affiliate"
          ? "outside"
          : "inside";

    const adjustedAdvance =
      BigInt(row.historicalAdvancePaidCents) - (subtractAdvanceByTakeoverId.get(row.id) ?? 0n);
    if (adjustedAdvance <= 0n) continue;

    results.push({
      takeoverId: row.id,
      projectId: row.projectId,
      contractId: row.contractId,
      contractVersionId: row.contractVersionId,
      contractCode: contract.code ?? null,
      contractName: contract.name,
      counterparty: contract.counterparty,
      signingSubjectType: version.signingSubjectType,
      contractRelationship,
      companyEntityIdSnapshot: version.companyEntityIdSnapshot ?? null,
      companyEntityVersionId: version.companyEntityVersionId ?? null,
      affiliateAssignmentId: version.affiliateAssignmentId ?? null,
      affiliateBusinessPartyVersionId: version.affiliateBusinessPartyVersionId ?? null,
      affiliateNameSnapshot: version.affiliateNameSnapshot ?? null,
      advancePaidCents: adjustedAdvance,
      activatedAt: row.activatedAt
    });
  }

  return results;
}

export function uncoveredHistoricalAdvanceProjectionFact(
  row: UncoveredHistoricalAdvanceTakeoverRow,
  project: { id: string; code: string; name: string }
): ProjectionFactInput {
  const occurredAt = row.activatedAt.toISOString();
  const payerSubject =
    row.contractRelationship === "outside"
      ? row.affiliateBusinessPartyVersionId
        ? { kind: "construction_enterprise" as const, id: row.affiliateBusinessPartyVersionId }
        : null
      : (row.companyEntityIdSnapshot ?? row.companyEntityVersionId)
        ? {
            kind: "participating_company" as const,
            id: (row.companyEntityIdSnapshot ?? row.companyEntityVersionId)!
          }
        : null;
  const subjectReferences: Array<{ kind: string; id: string }> = [];
  if (row.companyEntityIdSnapshot) {
    subjectReferences.push({ kind: "participating_company", id: row.companyEntityIdSnapshot });
  }
  if (row.companyEntityVersionId) {
    subjectReferences.push({ kind: "participating_company", id: row.companyEntityVersionId });
  }
  if (row.affiliateAssignmentId) {
    subjectReferences.push({ kind: "construction_enterprise", id: row.affiliateAssignmentId });
  }
  if (row.affiliateBusinessPartyVersionId) {
    subjectReferences.push({
      kind: "construction_enterprise",
      id: row.affiliateBusinessPartyVersionId
    });
  }

  return {
    id: `synthetic-advance-opening-paid:${row.takeoverId}`,
    projectId: project.id,
    projectCode: project.code,
    projectName: project.name,
    sourceType: CONTRACT_TAKEOVER_HISTORICAL_PAYMENT_SOURCE_TYPE,
    sourceBusinessId: simpleTakeoverOpeningPaidSourceBusinessId(row.takeoverId),
    sourceVersion: 1,
    sourceBusinessCode: `${row.contractCode ?? row.contractName}/历史期初预付`,
    occurredAt,
    confirmedAt: occurredAt,
    affiliateBusinessPartyVersionId: row.affiliateBusinessPartyVersionId ?? "",
    affiliateNameSnapshot: row.affiliateNameSnapshot ?? "",
    factKind: "downstream_payment",
    operatingLevel: "project",
    evidenceLevel: "A",
    amountCents: row.advancePaidCents,
    direction: "outflow",
    entryKind: "original",
    sourceSnapshot: {
      formalStatus: "confirmed",
      simpleOpeningPaidMode: "advance_opening_paid",
      takeoverId: row.takeoverId,
      contractId: row.contractId,
      contractVersionId: row.contractVersionId,
      contractCode: row.contractCode,
      contractName: row.contractName,
      counterparty: row.counterparty,
      signingSubjectType: row.signingSubjectType,
      contractRelationship: row.contractRelationship,
      companyEntityIdSnapshot: row.companyEntityIdSnapshot,
      companyEntityVersionId: row.companyEntityVersionId,
      amountCents: row.advancePaidCents.toString(),
      normalPaidCents: "0",
      advancePaidCents: row.advancePaidCents.toString(),
      totalHistoricalPaidCents: row.advancePaidCents.toString(),
      historicalAdvancePaidCents: row.advancePaidCents.toString(),
      affiliate: {
        assignmentId: row.affiliateAssignmentId,
        businessPartyVersionId: row.affiliateBusinessPartyVersionId,
        name: row.affiliateNameSnapshot
      }
    },
    debtorSubject: payerSubject,
    creditorSubject: null,
    costBearingCompanySubject: null,
    actualPayerSubject: payerSubject,
    subjectReferences,
    impacts: [
      {
        id: `synthetic-advance-opening-paid:${row.takeoverId}:notice`,
        impactKind: "evidence_gap_notice",
        amountCents: row.advancePaidCents,
        direction: "notice",
        subjectRole: payerSubject ? "actual_payer" : null,
        subjectKind: payerSubject?.kind ?? null,
        subjectId: payerSubject?.id ?? null,
        costCategoryCode: null,
        description:
          "历史合同接管超结算期初预付款（无对应期初结算可核销，不扣减当前项目可用资金）",
        impactSnapshot: {
          mode: "advance_opening_paid",
          historicalAdvancePaidCents: row.advancePaidCents.toString()
        }
      }
    ]
  };
}
