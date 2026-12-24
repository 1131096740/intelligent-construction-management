import { chinaDateOnly, type ContractRelationship } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import type { ProjectionFactInput, ProjectionFilters } from "./operating-projection.reducer";

export const PROJECT_CASH_RETURN_SOURCE_TYPE = "project_cash_return" as const;

export interface ActiveProjectCashReturnRow {
  id: string;
  code: string;
  projectId: string | null;
  attributionScope?: string;
  openingTreatment: string;
  sourceKind: string;
  linkedCompanyEntityId: string | null;
  linkedCompanyNameSnapshot: string | null;
  contractCodeSnapshot: string | null;
  counterpartyName: string | null;
  grossReturnedAmountCents: bigint;
  handlingFeeAmountCents: bigint;
  netCashReceivedCents: bigint;
  receivedOn: string;
  reduceOriginalCost: boolean;
  confirmedAt: Date;
  createdAt?: Date;
}

/**
 * Loads confirmed (and not-yet-reversed at readAt) project cash return registrations
 * effective on or before cutoffAt and confirmed on or before readAt (point-in-time
 * consistent with OperatingProjectionService & loadActiveOfflinePaidBackfills).
 */
export async function loadActiveProjectCashReturns(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  cutoffAt: Date,
  readAt: Date
): Promise<ActiveProjectCashReturnRow[]> {
  if (!projectIds.length) return [];
  const client = tx as unknown as {
    projectCashReturnRegistration?: Prisma.TransactionClient["projectCashReturnRegistration"];
  };
  if (typeof client.projectCashReturnRegistration?.findMany !== "function") {
    return [];
  }
  const cutoffDate = chinaDateOnly(cutoffAt);
  const rows = await client.projectCashReturnRegistration.findMany({
    where: {
      projectId: { in: [...projectIds] },
      status: { in: ["confirmed", "reversed"] },
      receivedOn: { lte: cutoffDate },
      confirmedAt: { lte: readAt },
      OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
    },
    select: {
      id: true,
      code: true,
      projectId: true,
      openingTreatment: true,
      sourceKind: true,
      linkedCompanyEntityId: true,
      linkedCompanyNameSnapshot: true,
      contractCodeSnapshot: true,
      counterpartyName: true,
      grossReturnedAmountCents: true,
      handlingFeeAmountCents: true,
      netCashReceivedCents: true,
      receivedOn: true,
      reduceOriginalCost: true,
      confirmedAt: true,
      createdAt: true
    },
    orderBy: [{ receivedOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
  });
  return rows.filter(
    (row): row is (typeof rows)[number] & { projectId: string; confirmedAt: Date } =>
      row.projectId !== null && row.confirmedAt !== null
  );
}

function relationshipForSourceKind(sourceKind: string): ContractRelationship {
  if (sourceKind === "inside_contract") return "inside";
  if (sourceKind === "outside_contract") return "outside";
  return "non_contract";
}

function occurredAtIso(receivedOn: string): string {
  // Align with Beijing calendar day midday UTC+8 -> 04:00:00Z so chinaDateOnly(occurredAt) === receivedOn.
  return `${receivedOn}T04:00:00.000Z`;
}

/**
 * Projects a single active project cash return into operating cost adjustments:
 * 1) If reduceOriginalCost=true: reduces confirmed_cost by grossReturnedAmountCents.
 *    For inside_contract with linkedCompanyEntityId, attributes the reduction to that company
 *    so the company subledger drops the phantom cost without constructing internal debt.
 * 2) If handlingFeeAmountCents > 0: books project-level handling fee as confirmed_cost (increase),
 *    borne strictly by the project (never assigned to a company subledger).
 * Original contract settlement/paid/payable figures remain untouched.
 */
export function projectCashReturnProjectionFacts(
  row: ActiveProjectCashReturnRow,
  project: { id: string; code: string; name: string }
): ProjectionFactInput[] {
  if (!row.projectId || row.attributionScope === "company_pool") {
    return [];
  }
  const facts: ProjectionFactInput[] = [];
  const occurredAt = occurredAtIso(row.receivedOn);
  const confirmedAt = row.confirmedAt.toISOString();
  const counterpartyTag = row.counterpartyName ? `·${row.counterpartyName}` : "";

  if (row.reduceOriginalCost && row.grossReturnedAmountCents > 0n) {
    const insideCompany =
      row.sourceKind === "inside_contract" && row.linkedCompanyEntityId
        ? {
            kind: "participating_company" as const,
            id: row.linkedCompanyEntityId,
            name: row.linkedCompanyNameSnapshot ?? ""
          }
        : null;
    facts.push({
      id: `cash-return:cost-offset:${row.id}`,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: PROJECT_CASH_RETURN_SOURCE_TYPE,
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
      amountCents: row.grossReturnedAmountCents,
      direction: "inflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: relationshipForSourceKind(row.sourceKind),
        cashReturnCode: row.code,
        cashReturnLeg: "cost_offset",
        contractCode: row.contractCodeSnapshot,
        openingTreatment: row.openingTreatment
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
          id: `cash-return:cost-offset:${row.id}:impact`,
          impactKind: "confirmed_cost",
          amountCents: row.grossReturnedAmountCents,
          direction: "decrease",
          subjectRole: insideCompany ? "cost_bearing_company" : null,
          subjectKind: insideCompany ? "participating_company" : null,
          subjectId: insideCompany ? insideCompany.id : null,
          costCategoryCode: "other_project_cost",
          description: `项目现金回流冲减原成本（${row.code}${counterpartyTag}）`
        }
      ]
    });
  }

  if (row.handlingFeeAmountCents > 0n) {
    facts.push({
      id: `cash-return:fee:${row.id}`,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: PROJECT_CASH_RETURN_SOURCE_TYPE,
      sourceBusinessId: row.id,
      sourceVersion: 1,
      sourceBusinessCode: row.code,
      occurredAt,
      confirmedAt,
      affiliateBusinessPartyVersionId: "",
      affiliateNameSnapshot: "",
      factKind: "expense",
      operatingLevel: "project",
      evidenceLevel: "A",
      amountCents: row.handlingFeeAmountCents,
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        cashReturnCode: row.code,
        cashReturnLeg: "handling_fee",
        openingTreatment: row.openingTreatment
      },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: null,
      actualPayerSubject: null,
      subjectReferences: [],
      impacts: [
        {
          id: `cash-return:fee:${row.id}:impact`,
          impactKind: "confirmed_cost",
          amountCents: row.handlingFeeAmountCents,
          direction: "increase",
          subjectRole: null,
          subjectKind: null,
          subjectId: null,
          costCategoryCode: "other_project_cost",
          description: `项目现金回流手续费（${row.code}${counterpartyTag}，项目承担）`
        }
      ]
    });
  }

  return facts;
}

/**
 * Sums net public cash inflows from project cash returns for project-merged views.
 * Never attributed to a company subledger or construction enterprise subledger.
 */
export function summarizeProjectCashReturnPublicCashInflow(
  rows: readonly ActiveProjectCashReturnRow[],
  filters: ProjectionFilters | undefined
): bigint {
  if (
    filters?.companyEntityId ||
    filters?.constructionEnterpriseId ||
    filters?.costCategoryCode ||
    filters?.counterpartyId
  ) {
    return 0n;
  }
  if (filters?.sourceType && filters.sourceType !== PROJECT_CASH_RETURN_SOURCE_TYPE) return 0n;
  let total = 0n;
  for (const row of rows) {
    if (!row.projectId || row.attributionScope === "company_pool") continue;
    if (row.openingTreatment === "included_in_opening") continue;
    if (
      filters?.contractRelationship &&
      relationshipForSourceKind(row.sourceKind) !== filters.contractRelationship
    ) {
      continue;
    }
    total += row.netCashReceivedCents;
  }
  return total;
}

/**
 * Sums net cash returned to public cash on cost-reducing cash returns so
 * `actualFunds.projectExternalPaidCents` does not double-count recycled cash
 * when it is subsequently spent from public cash.
 */
export function summarizeProjectCashReturnExternalPaidOffset(
  rows: readonly ActiveProjectCashReturnRow[],
  filters: ProjectionFilters | undefined
): bigint {
  if (
    filters?.companyEntityId ||
    filters?.constructionEnterpriseId ||
    filters?.costCategoryCode ||
    filters?.counterpartyId
  ) {
    return 0n;
  }
  if (filters?.sourceType && filters.sourceType !== PROJECT_CASH_RETURN_SOURCE_TYPE) return 0n;
  let total = 0n;
  for (const row of rows) {
    if (!row.projectId || row.attributionScope === "company_pool") continue;
    if (row.openingTreatment === "included_in_opening") continue;
    if (!row.reduceOriginalCost || row.netCashReceivedCents <= 0n) continue;
    if (
      filters?.contractRelationship &&
      relationshipForSourceKind(row.sourceKind) !== filters.contractRelationship
    ) {
      continue;
    }
    total += row.netCashReceivedCents;
  }
  return total;
}
