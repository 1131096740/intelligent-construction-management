import {
  chinaDateOnly,
  PRIMARY_COST_CATEGORY_CODES,
  type PrimaryCostCategoryCode
} from "@jiangkong/shared-domain";
import type { Prisma } from "@prisma/client";
import type { ProjectionFactInput } from "./operating-projection.reducer";

export const OFFLINE_PAID_BACKFILL_SOURCE_TYPE = "offline_paid_backfill" as const;

export interface ActiveOfflinePaidBackfillRow {
  id: string;
  code: string;
  projectId: string;
  businessType: string;
  accountKind: string;
  accountNameSnapshot: string;
  companyEntityId: string | null;
  openingTreatment: string;
  paidOn: string;
  paidAmountCents: bigint;
  loanOffsetAmountCents: bigint;
  costCategoryCode: string | null;
  payeeName: string;
  summary: string;
  confirmedAt: Date;
}

const validCategorySet = new Set<string>(PRIMARY_COST_CATEGORY_CODES);

function normalizedCategory(code: string | null): PrimaryCostCategoryCode {
  if (code && validCategorySet.has(code)) return code as PrimaryCostCategoryCode;
  return "project_daily_expense";
}

function occurredAtIso(paidOn: string): string {
  return `${paidOn}T04:00:00.000Z`;
}

/**
 * Loads confirmed, non-reversed project-scoped offline paid backfill records
 * effective on or before cutoffAt and confirmed on or before readAt.
 */
export async function loadActiveOfflinePaidBackfills(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  cutoffAt: Date,
  readAt: Date
): Promise<ActiveOfflinePaidBackfillRow[]> {
  if (!projectIds.length) return [];
  const client = tx as unknown as {
    offlinePaidBackfillRecord?: Prisma.TransactionClient["offlinePaidBackfillRecord"];
  };
  if (typeof client.offlinePaidBackfillRecord?.findMany !== "function") {
    return [];
  }
  const cutoffDate = chinaDateOnly(cutoffAt);
  const rows = await client.offlinePaidBackfillRecord.findMany({
    where: {
      projectId: { in: [...projectIds] },
      status: { in: ["confirmed", "reversed"] },
      paidOn: { lte: cutoffDate },
      confirmedAt: { lte: readAt },
      OR: [{ reversedAt: null }, { reversedAt: { gt: readAt } }]
    },
    select: {
      id: true,
      code: true,
      projectId: true,
      businessType: true,
      accountKind: true,
      accountNameSnapshot: true,
      companyEntityId: true,
      openingTreatment: true,
      paidOn: true,
      paidAmountCents: true,
      loanOffsetAmountCents: true,
      costCategoryCode: true,
      payeeName: true,
      summary: true,
      confirmedAt: true
    },
    orderBy: [{ paidOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
  });
  return rows.filter(
    (row): row is ActiveOfflinePaidBackfillRow =>
      row.projectId !== null && row.confirmedAt !== null
  );
}

/**
 * Projects one confirmed offline paid backfill record into project confirmed_cost:
 * - For expense_reimbursement / incidental_expense / spot_procurement_payment: books paidAmountCents;
 * - For employee_loan: books ONLY loanOffsetAmountCents (invoice-offset portion); un-offset loan balance stays receivable.
 */
export function offlinePaidBackfillProjectionFacts(
  row: ActiveOfflinePaidBackfillRow,
  project: { id: string; code: string; name: string }
): ProjectionFactInput[] {
  const costAmountCents =
    row.businessType === "employee_loan" ? row.loanOffsetAmountCents : row.paidAmountCents;
  if (costAmountCents <= 0n) return [];

  const companySubject =
    row.accountKind === "company" && row.companyEntityId
      ? {
          kind: "participating_company" as const,
          id: row.companyEntityId,
          name: row.accountNameSnapshot
        }
      : null;

  return [
    {
      id: `offline-backfill:cost:${row.id}`,
      projectId: project.id,
      projectCode: project.code,
      projectName: project.name,
      sourceType: OFFLINE_PAID_BACKFILL_SOURCE_TYPE,
      sourceBusinessId: row.id,
      sourceVersion: 1,
      sourceBusinessCode: row.code,
      occurredAt: occurredAtIso(row.paidOn),
      confirmedAt: row.confirmedAt.toISOString(),
      affiliateBusinessPartyVersionId: "",
      affiliateNameSnapshot: "",
      factKind: "expense",
      operatingLevel: companySubject ? "participating_company" : "project",
      evidenceLevel: "A",
      amountCents: costAmountCents,
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        backfillCode: row.code,
        businessType: row.businessType,
        openingTreatment: row.openingTreatment
      },
      debtorSubject: null,
      creditorSubject: null,
      costBearingCompanySubject: companySubject,
      actualPayerSubject: companySubject,
      subjectReferences: companySubject
        ? [{ kind: "participating_company", id: companySubject.id }]
        : [],
      impacts: [
        {
          id: `offline-backfill:cost:${row.id}:impact`,
          impactKind: "confirmed_cost",
          amountCents: costAmountCents,
          direction: "increase",
          subjectRole: companySubject ? "cost_bearing_company" : null,
          subjectKind: companySubject ? "participating_company" : null,
          subjectId: companySubject ? companySubject.id : null,
          costCategoryCode: normalizedCategory(row.costCategoryCode),
          description: `线下已付补录（${row.code}·${row.payeeName}）：${row.summary}`
        }
      ]
    }
  ];
}
