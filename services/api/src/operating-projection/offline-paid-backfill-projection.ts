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
  companyNameSnapshot?: string | null;
  openingTreatment: string;
  paidOn: string;
  paidAmountCents: bigint;
  loanOffsetAmountCents: bigint;
  loanRepaidAmountCents?: bigint;
  remainingLoanAmountCents?: bigint;
  costCategoryCode: string | null;
  payeeName: string;
  summary: string;
  loanEntryId?: string | null;
  confirmedAt: Date;
}

export interface OfflinePaidBackfillParticipatingMembership {
  projectId: string;
  companyEntityId: string;
  companyNameSnapshot?: string | null;
  effectiveFrom: Date;
  endedAt: Date | null;
}

const validCategorySet = new Set<string>(PRIMARY_COST_CATEGORY_CODES);

function normalizedCategory(code: string | null): PrimaryCostCategoryCode {
  if (code && validCategorySet.has(code)) return code as PrimaryCostCategoryCode;
  return "project_daily_expense";
}

function occurredAtIso(paidOn: string): string {
  return `${paidOn}T04:00:00.000Z`;
}

function isCompanyParticipatingOnDate(
  row: Pick<ActiveOfflinePaidBackfillRow, "projectId" | "accountKind" | "companyEntityId" | "paidOn">,
  participatingCompanies: readonly OfflinePaidBackfillParticipatingMembership[]
): boolean {
  if (row.accountKind !== "company" || !row.companyEntityId) return false;
  return participatingCompanies.some(
    (membership) =>
      membership.projectId === row.projectId &&
      membership.companyEntityId === row.companyEntityId &&
      chinaDateOnly(membership.effectiveFrom) <= row.paidOn &&
      (membership.endedAt === null || chinaDateOnly(membership.endedAt) > row.paidOn)
  );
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
    companyEntity?: Prisma.TransactionClient["companyEntity"];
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
      loanRepaidAmountCents: true,
      remainingLoanAmountCents: true,
      costCategoryCode: true,
      payeeName: true,
      summary: true,
      loanEntryId: true,
      confirmedAt: true
    },
    orderBy: [{ paidOn: "asc" }, { confirmedAt: "asc" }, { id: "asc" }]
  });
  const activeRows = rows.filter(
    (row): row is typeof row & { projectId: string; confirmedAt: Date } =>
      row.projectId !== null && row.confirmedAt !== null
  );
  const companyIds = [
    ...new Set(
      activeRows
        .filter((row) => row.accountKind === "company" && row.companyEntityId)
        .map((row) => row.companyEntityId as string)
    )
  ];
  const companyNameById = new Map<string, string>();
  if (companyIds.length && typeof client.companyEntity?.findMany === "function") {
    const companies = await client.companyEntity.findMany({
      where: { id: { in: companyIds } },
      select: { id: true, name: true }
    });
    for (const company of companies) {
      if (company.name) companyNameById.set(company.id, company.name);
    }
  }
  return activeRows.map((row) => ({
    ...row,
    companyNameSnapshot:
      row.companyEntityId ? companyNameById.get(row.companyEntityId) ?? null : null
  }));
}

/**
 * Projects one confirmed offline paid backfill record into project confirmed_cost,
 * employee loan receivable_increase, and (when openingTreatment === "post_opening_deduct")
 * real cash outflow impacts:
 * - For expense_reimbursement / incidental_expense / spot_procurement_payment: books paidAmountCents as confirmed_cost;
 * - For employee_loan: books loanOffsetAmountCents as confirmed_cost and remaining un-offset loan as
 *   receivable_increase so later employee repayments/offsets never drive project receivable negative;
 * - For post_opening_deduct: emits company_project_funds_decrease (for participating company) or
 *   public_cash_funds_decrease (for public cash) matching the real fund account debit.
 */
export function offlinePaidBackfillProjectionFacts(
  row: ActiveOfflinePaidBackfillRow,
  project: { id: string; code: string; name: string },
  participatingCompanies?: readonly OfflinePaidBackfillParticipatingMembership[]
): ProjectionFactInput[] {
  const costAmountCents =
    row.businessType === "employee_loan" ? row.loanOffsetAmountCents : row.paidAmountCents;
  const computedRemainingLoanCents =
    row.businessType === "employee_loan"
      ? row.paidAmountCents - row.loanOffsetAmountCents - (row.loanRepaidAmountCents ?? 0n)
      : 0n;
  const receivableLoanCents =
    row.businessType === "employee_loan"
      ? (row.remainingLoanAmountCents !== undefined
          ? (row.remainingLoanAmountCents > 0n ? row.remainingLoanAmountCents : 0n)
          : (computedRemainingLoanCents > 0n ? computedRemainingLoanCents : 0n))
      : 0n;
  const fundsOutflowCents =
    row.openingTreatment === "post_opening_deduct" && row.paidAmountCents > 0n
      ? row.paidAmountCents
      : 0n;
  if (costAmountCents <= 0n && receivableLoanCents <= 0n && fundsOutflowCents <= 0n) return [];

  const resolvedCompanyName =
    row.accountKind === "company" && row.companyEntityId
      ? row.companyNameSnapshot ??
        participatingCompanies?.find(
          (membership) =>
            membership.projectId === row.projectId &&
            membership.companyEntityId === row.companyEntityId &&
            membership.companyNameSnapshot
        )?.companyNameSnapshot ??
        row.accountNameSnapshot
      : null;

  const companySubject =
    row.accountKind === "company" && row.companyEntityId
      ? {
          kind: "participating_company" as const,
          id: row.companyEntityId,
          name: resolvedCompanyName ?? row.accountNameSnapshot
        }
      : null;

  const actualPayerSubject =
    row.accountKind === "public_cash"
      ? { kind: "public_cash" as const, id: "public_cash" }
      : companySubject;

  const impacts: ProjectionFactInput["impacts"] = [];
  if (costAmountCents > 0n) {
    impacts.push({
      id: `offline-backfill:cost:${row.id}:impact`,
      impactKind: "confirmed_cost",
      amountCents: costAmountCents,
      direction: "increase",
      subjectRole: companySubject ? "cost_bearing_company" : null,
      subjectKind: companySubject ? "participating_company" : null,
      subjectId: companySubject ? companySubject.id : null,
      costCategoryCode: normalizedCategory(row.costCategoryCode),
      description: `线下已付补录（${row.code}·${row.payeeName}）：${row.summary}`
    });
  }

  if (receivableLoanCents > 0n) {
    impacts.push({
      id: `offline-backfill:loan:${row.id}:impact`,
      impactKind: "receivable_increase",
      amountCents: receivableLoanCents,
      direction: "increase",
      subjectRole: companySubject ? "creditor" : null,
      subjectKind: companySubject ? "participating_company" : null,
      subjectId: companySubject ? companySubject.id : null,
      costCategoryCode: null,
      description: `线下已付补录员工暂支挂账应收（${row.code}·${row.payeeName}）：${row.summary}`
    });
  }

  let emittedFundsOutflowCents = 0n;
  if (fundsOutflowCents > 0n) {
    if (row.accountKind === "public_cash") {
      emittedFundsOutflowCents = fundsOutflowCents;
      impacts.push({
        id: `offline-backfill:funds:${row.id}:impact`,
        impactKind: "public_cash_funds_decrease",
        amountCents: fundsOutflowCents,
        direction: "decrease",
        subjectRole: "actual_payer",
        subjectKind: "public_cash",
        subjectId: "public_cash",
        costCategoryCode: null,
        description: `线下已付补录实付扣减公共现金（${row.code}·${row.payeeName}）：${row.summary}`
      });
    } else if (
      companySubject &&
      (!participatingCompanies || isCompanyParticipatingOnDate(row, participatingCompanies))
    ) {
      emittedFundsOutflowCents = fundsOutflowCents;
      impacts.push({
        id: `offline-backfill:funds:${row.id}:impact`,
        impactKind: "company_project_funds_decrease",
        amountCents: fundsOutflowCents,
        direction: "decrease",
        subjectRole: "fund_holder",
        subjectKind: "participating_company",
        subjectId: companySubject.id,
        costCategoryCode: null,
        description: `线下已付补录实付扣减公司资金（${row.code}·${companySubject.name}）：${row.summary}`
      });
    }
  }

  if (!impacts.length) return [];

  const totalEconomicCents = costAmountCents + receivableLoanCents;
  const factAmountCents =
    emittedFundsOutflowCents > totalEconomicCents ? emittedFundsOutflowCents : totalEconomicCents;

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
      factKind:
        row.businessType === "employee_loan" && costAmountCents <= 0n
          ? "employee_loan"
          : emittedFundsOutflowCents > 0n
            ? "downstream_payment"
            : "expense",
      operatingLevel: companySubject ? "participating_company" : "project",
      evidenceLevel: "A",
      amountCents: factAmountCents,
      direction: "outflow",
      entryKind: "original",
      sourceSnapshot: {
        contractRelationship: "non_contract",
        backfillCode: row.code,
        businessType: row.businessType,
        openingTreatment: row.openingTreatment
      },
      debtorSubject: null,
      creditorSubject: receivableLoanCents > 0n ? companySubject : null,
      costBearingCompanySubject: companySubject,
      actualPayerSubject,
      subjectReferences: companySubject
        ? [{ kind: "participating_company", id: companySubject.id }]
        : [],
      impacts
    }
  ];
}
