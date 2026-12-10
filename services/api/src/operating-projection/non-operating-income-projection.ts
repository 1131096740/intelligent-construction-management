import { chinaDateOnly } from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import { nonOperatingIncomeCategoryLabel } from "../fund-account/non-operating-income.dto";
import type {
  ProjectionFactInput,
  ProjectionFilters
} from "./operating-projection.reducer";

export const NON_OPERATING_INCOME_SOURCE_TYPE =
  "non_operating_income" as const;

export interface ActiveNonOperatingIncomeRow {
  id: string;
  code: string;
  projectId: string;
  accountId: string;
  accountKind: string;
  accountNameSnapshot: string;
  companyEntityId: string | null;
  openingTreatment: string;
  incomeCategory: string;
  payerName: string;
  amountCents: bigint;
  receivedOn: string;
  evidenceReference: string;
  note: string | null;
  confirmedAt: Date;
}

export interface NonOperatingIncomeParticipatingMembership {
  projectId: string;
  companyEntityId: string;
  effectiveFrom: Date;
  endedAt: Date | null;
}

function occurredAtIso(receivedOn: string): string {
  // Align with Beijing calendar day midday UTC+8 -> 04:00:00Z so chinaDateOnly(occurredAt) === receivedOn.
  return `${receivedOn}T04:00:00.000Z`;
}

/**
 * Loads confirmed (and not-yet-reversed at readAt) project-scoped non-operating income
 * registrations effective on or before cutoffAt and confirmed on or before readAt.
 * Company-daily records (`projectId IS NULL`) never enter any project operating ledger.
 */
export async function loadActiveNonOperatingIncomes(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  cutoffAt: Date,
  readAt: Date
): Promise<ActiveNonOperatingIncomeRow[]> {
  if (!projectIds.length) return [];
  const client = tx as unknown as {
    nonOperatingIncomeRegistration?: Prisma.TransactionClient["nonOperatingIncomeRegistration"];
  };
  if (typeof client.nonOperatingIncomeRegistration?.findMany !== "function") {
    return [];
  }
  const cutoffDate = chinaDateOnly(cutoffAt);
  const rows = await client.nonOperatingIncomeRegistration.findMany({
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
      accountId: true,
      accountKind: true,
      accountNameSnapshot: true,
      companyEntityId: true,
      openingTreatment: true,
      incomeCategory: true,
      payerName: true,
      amountCents: true,
      receivedOn: true,
      evidenceReference: true,
      note: true,
      confirmedAt: true
    },
    orderBy: [{ receivedOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
  });
  return rows.filter(
    (row): row is ActiveNonOperatingIncomeRow =>
      row.projectId !== null && row.confirmedAt !== null
  );
}

/**
 * Checks whether the receiving company was an active ProjectParticipatingCompany
 * on `receivedOn`. Only when true may `company_project_funds_increase` be emitted
 * without triggering a holder-alias integrity conflict (`moneyComplete = false`).
 */
export function isNonOperatingIncomeReceivingCompanyParticipating(
  row: Pick<
    ActiveNonOperatingIncomeRow,
    "projectId" | "accountKind" | "companyEntityId" | "receivedOn"
  >,
  memberships: readonly NonOperatingIncomeParticipatingMembership[]
): boolean {
  if (row.accountKind !== "company" || !row.companyEntityId) return false;
  return memberships.some((membership) => {
    if (
      membership.projectId !== row.projectId ||
      membership.companyEntityId !== row.companyEntityId
    ) {
      return false;
    }
    if (row.receivedOn < chinaDateOnly(membership.effectiveFrom)) return false;
    if (membership.endedAt && row.receivedOn >= chinaDateOnly(membership.endedAt)) {
      return false;
    }
    return true;
  });
}

/**
 * Projects one confirmed project-scoped non-operating income under Owner Policy "记法 B":
 * - Always records `non_operating_income` impact (never `confirmed_income`, `receivable_*`, or `confirmed_cost`);
 * - Company account receipt (`accountKind === "company"` & `companyEntityId`): appears in BOTH
 *   project-merged overview AND that receiving company's subledger (0 for other companies, no internal debt);
 * - Public cash receipt (`accountKind === "public_cash"`): appears ONLY in project-merged overview (0 for any company);
 * - Actual funds guard: `included_in_opening` NEVER enters `actualFunds`; `post_opening_add` emits
 *   `company_project_funds_increase` ONLY if the receiving company was an active `ProjectParticipatingCompany`
 *   on `receivedOn`, otherwise flows through `summarizeNonOperatingIncomeBypassInflow` so `moneyComplete`
 *   is never broken.
 */
export function nonOperatingIncomeProjectionFacts(
  row: ActiveNonOperatingIncomeRow,
  project: { id: string; code: string; name: string },
  participatingCompanies: readonly NonOperatingIncomeParticipatingMembership[]
): ProjectionFactInput[] {
  if (row.amountCents <= 0n) return [];
  const occurredAt = occurredAtIso(row.receivedOn);
  const confirmedAt = row.confirmedAt.toISOString();
  const categoryLabel = nonOperatingIncomeCategoryLabel(row.incomeCategory);

  const receivingCompany =
    row.accountKind === "company" && row.companyEntityId
      ? {
          kind: "participating_company" as const,
          id: row.companyEntityId,
          name: row.accountNameSnapshot
        }
      : null;

  const isParticipatingOnReceivedDate =
    row.openingTreatment === "post_opening_add" &&
    isNonOperatingIncomeReceivingCompanyParticipating(
      row,
      participatingCompanies
    );

  const impacts: ProjectionFactInput["impacts"] = [
    {
      id: `non-operating-income:income:${row.id}:impact`,
      impactKind: "non_operating_income",
      amountCents: row.amountCents,
      direction: "increase",
      subjectRole: receivingCompany ? "payee" : null,
      subjectKind: receivingCompany ? "participating_company" : null,
      subjectId: receivingCompany ? receivingCompany.id : null,
      costCategoryCode: null,
      description: `营业外收入（${row.code}·${categoryLabel}·${row.payerName}）`
    }
  ];

  if (isParticipatingOnReceivedDate && receivingCompany) {
    impacts.push({
      id: `non-operating-income:funds:${row.id}:impact`,
      impactKind: "company_project_funds_increase",
      amountCents: row.amountCents,
      direction: "increase",
      subjectRole: "fund_holder",
      subjectKind: "participating_company",
      subjectId: receivingCompany.id,
      costCategoryCode: null,
      description: `营业外收入实收到账（${row.code}·${row.accountNameSnapshot}）`
    });
  }

  return [
    {
      id: `non-operating-income:${row.id}`,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: NON_OPERATING_INCOME_SOURCE_TYPE,
      sourceBusinessId: row.id,
      sourceVersion: 1,
      sourceBusinessCode: row.code,
      occurredAt,
      confirmedAt,
      affiliateBusinessPartyVersionId: "",
      affiliateNameSnapshot: "",
      factKind: "non_operating_income",
      operatingLevel: receivingCompany ? "participating_company" : "project",
      evidenceLevel: "A",
      amountCents: row.amountCents,
      direction: "inflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        nonOperatingIncomeCode: row.code,
        incomeCategory: row.incomeCategory,
        payerName: row.payerName,
        accountKind: row.accountKind,
        openingTreatment: row.openingTreatment
      },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: null,
      actualPayerSubject: null,
      subjectReferences: receivingCompany
        ? [{ kind: "participating_company", id: receivingCompany.id }]
        : [],
      impacts
    }
  ];
}

/**
 * Sums project-merged bypass inflows for `post_opening_add` non-operating incomes that
 * did NOT emit `company_project_funds_increase` (i.e., `public_cash` receipts and
 * non-participating company collections), ensuring `actualFunds.confirmedProjectInflowsCents`
 * reflects real post-opening cash inflows without failing `resolveCanonicalHolder`.
 */
export function summarizeNonOperatingIncomeBypassInflow(
  rows: readonly ActiveNonOperatingIncomeRow[],
  participatingCompanies: readonly NonOperatingIncomeParticipatingMembership[],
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
  if (
    filters?.sourceType &&
    filters.sourceType !== NON_OPERATING_INCOME_SOURCE_TYPE
  ) {
    return 0n;
  }
  if (
    filters?.contractRelationship &&
    filters.contractRelationship !== "non_contract"
  ) {
    return 0n;
  }
  let total = 0n;
  for (const row of rows) {
    if (row.openingTreatment === "included_in_opening") continue;
    if (
      isNonOperatingIncomeReceivingCompanyParticipating(
        row,
        participatingCompanies
      )
    ) {
      continue;
    }
    total += row.amountCents;
  }
  return total;
}
