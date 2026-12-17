import { chinaDateOnly, type ContractRelationship } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import type { ProjectionFactInput } from "./operating-projection.reducer";

export const CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_TYPE =
  "contract_legacy_debt_offset" as const;

export interface ActiveContractLegacyDebtOffsetRow {
  id: string;
  code: string;
  projectId: string;
  sourceKind: string;
  contractId: string | null;
  affiliateContractFactId: string | null;
  linkedCompanyEntityId: string | null;
  linkedCompanyNameSnapshot: string | null;
  contractCodeSnapshot: string | null;
  contractNameSnapshot: string | null;
  supplierName: string;
  legacyProjectName: string;
  amountCents: bigint;
  occurredOn: string;
  confirmedAt: Date;
  createdAt?: Date;
}

/**
 * Loads confirmed (and not-yet-reversed at readAt) legacy debt offset records
 * whose occurredOn <= cutoffDate and confirmedAt <= readAt (point-in-time consistent
 * with OperatingProjectionService).
 */
export async function loadActiveContractLegacyDebtOffsets(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  cutoffAt: Date,
  readAt: Date
): Promise<ActiveContractLegacyDebtOffsetRow[]> {
  if (!projectIds.length) return [];
  const client = tx as unknown as {
    contractLegacyDebtOffset?: Prisma.TransactionClient["contractLegacyDebtOffset"];
  };
  if (typeof client.contractLegacyDebtOffset?.findMany !== "function") {
    return [];
  }
  const cutoffDate = chinaDateOnly(cutoffAt);
  const rows = await client.contractLegacyDebtOffset.findMany({
    where: {
      projectId: { in: [...projectIds] },
      status: { in: ["confirmed", "reversed"] },
      occurredOn: { lte: cutoffDate },
      confirmedAt: { lte: readAt },
      OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
    },
    select: {
      id: true,
      code: true,
      projectId: true,
      sourceKind: true,
      contractId: true,
      affiliateContractFactId: true,
      linkedCompanyEntityId: true,
      linkedCompanyNameSnapshot: true,
      contractCodeSnapshot: true,
      contractNameSnapshot: true,
      supplierName: true,
      legacyProjectName: true,
      amountCents: true,
      occurredOn: true,
      confirmedAt: true,
      createdAt: true
    },
    orderBy: [{ occurredOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
  });
  return rows.filter(
    (row): row is (typeof rows)[number] & { confirmedAt: Date } =>
      row.confirmedAt !== null
  );
}

function relationshipForSourceKind(sourceKind: string): ContractRelationship {
  if (sourceKind === "inside_contract") return "inside";
  return "outside";
}

function occurredAtIso(occurredOn: string): string {
  // Align with Beijing calendar day midday UTC+8 -> 04:00:00Z so chinaDateOnly(occurredAt) === occurredOn.
  return `${occurredOn}T04:00:00.000Z`;
}

/**
 * Projects a single active legacy debt offset into operating ledger cost reduction:
 * - Decreases `confirmed_cost` by `amountCents` on the new project;
 * - For `inside_contract` with `linkedCompanyEntityId`, attributes the reduction to that
 *   participating company subledger so company-level cost drops cleanly too;
 * - NEVER alters original contract settled/paid/payable figures;
 * - NEVER touches any bank account or public cash balance.
 */
export function contractLegacyDebtOffsetProjectionFacts(
  row: ActiveContractLegacyDebtOffsetRow,
  project: { id: string; code: string; name: string }
): ProjectionFactInput[] {
  if (row.amountCents <= 0n) return [];
  const occurredAt = occurredAtIso(row.occurredOn);
  const confirmedAt = row.confirmedAt.toISOString();
  const insideCompany =
    row.sourceKind === "inside_contract" && row.linkedCompanyEntityId
      ? {
          kind: "participating_company" as const,
          id: row.linkedCompanyEntityId,
          name: row.linkedCompanyNameSnapshot ?? ""
        }
      : null;

  return [
    {
      id: `legacy-debt-offset:cost-offset:${row.id}`,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: CONTRACT_LEGACY_DEBT_OFFSET_SOURCE_TYPE,
      sourceBusinessId: row.id,
      sourceVersion: 1,
      sourceBusinessCode: row.code,
      occurredAt,
      confirmedAt,
      affiliateBusinessPartyVersionId: "",
      affiliateNameSnapshot: "",
      factKind: "expense",
      operatingLevel: insideCompany ? "participating_company" : "project",
      evidenceLevel: "A",
      amountCents: row.amountCents,
      direction: "inflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: relationshipForSourceKind(row.sourceKind),
        legacyDebtOffsetCode: row.code,
        legacyProjectName: row.legacyProjectName,
        supplierName: row.supplierName,
        contractCode: row.contractCodeSnapshot,
        contractName: row.contractNameSnapshot
      },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: insideCompany,
      actualPayerSubject: null,
      subjectReferences: insideCompany
        ? [{ kind: "participating_company", id: insideCompany.id }]
        : [],
      impacts: [
        {
          id: `legacy-debt-offset:cost-offset:${row.id}:impact`,
          impactKind: "confirmed_cost",
          amountCents: row.amountCents,
          direction: "decrease",
          subjectRole: insideCompany ? "cost_bearing_company" : null,
          subjectKind: insideCompany ? "participating_company" : null,
          subjectId: insideCompany ? insideCompany.id : null,
          costCategoryCode: "other_project_cost",
          description: `抵扣老项目旧欠冲减原成本（${row.code}·老项目：${row.legacyProjectName}·${row.supplierName}）`
        }
      ]
    }
  ];
}
