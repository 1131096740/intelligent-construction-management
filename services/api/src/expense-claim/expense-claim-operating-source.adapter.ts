import { BadRequestException } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { businessAmountFromLegacyCents, businessAmountToLegacyCents, chinaDateOnly, normalizeBusinessAmount, sumBusinessAmounts, tryBuildEmployeeLoanBorrowerKey, type PrimaryCostCategoryCode } from "@jiangkong/shared-domain";
import type { OperatingMoneyInput } from "../operating-ledger/operating-money-protocol";
import { observeRegisteredOperationalPaymentSource } from "../fund-account/registered-operational-payment";
import { OTHER_PROJECT_PAYMENT_CATEGORIES } from "./other-project-payment";

import {
  frozenAffiliateFromJson,
  occurredBeforeEffectiveDate,
  readAffiliateSnapshot,
  readOperatingLedgerEffectiveDate,
  requiredJsonDate,
  requiredJsonMoney,
  requiredJsonRecord,
  requiredJsonText,
  sourceJson,
  stableNamedSubjectId
} from "../operating-ledger/formal-operating-source.helpers";
import type {
  AppendOperatingFactInput,
  OperatingImpactInput,
  OperatingSubjectReference
} from "../operating-ledger/operating-ledger.service";
import type {
  OperatingSourceAdapter,
  OperatingSourceFactInput,
  OperatingSourceLocator,
  OperatingSourceSnapshot
} from "../operating-ledger/operating-source-adapter";

export const EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE = "expense_claim_approval";
export const EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE =
  "expense_claim_payment_execution";
export const EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE =
  "employee_project_loan_entry";

/**
 * 解析费用报销/零星费用生效的承担债务公司主体（与审批入账及数据库约束口径严格一致）：
 * - 当 `costBearingCompanySpecified === true` 时，以 `costBearingCompanyEntityId` 为唯一真相（允许 `null` 表示项目承担、无单一承担公司）；
 * - 否则回退至历史/公司日常的 `companyEntityId`。
 */
export function resolveExpenseClaimDebtorCompanyId(claim: {
  companyEntityId?: string | null;
  costBearingCompanySpecified?: boolean | null;
  costBearingCompanyEntityId?: string | null;
}): string | null {
  if (claim.costBearingCompanySpecified) {
    return claim.costBearingCompanyEntityId?.trim() || null;
  }
  return claim.companyEntityId?.trim() || null;
}

const INCIDENTAL_EXPENSE_COST_CATEGORIES: Readonly<Record<string, PrimaryCostCategoryCode>> = {
  temporary_service: "site_construction_and_measures",
  temporary_machinery_shift: "machinery_and_rental",
  sporadic_labor: "crew_and_labor",
  other_incidental: "other_project_cost",
  procurement_office_supplies: "project_daily_expense",
  procurement_construction_tools: "site_construction_and_measures",
  procurement_equipment: "machinery_and_rental",
  procurement_software: "project_daily_expense",
  procurement_services: "site_construction_and_measures",
  procurement_gifts: "project_daily_expense",
  procurement_logistics: "project_daily_expense",
  procurement_meals: "project_daily_expense",
  procurement_utilities: "project_daily_expense",
  procurement_other: "other_project_cost"
};

export function resolveIncidentalExpenseCostCategoryCode(
  category: string | null | undefined,
  options?: { strict?: boolean }
): PrimaryCostCategoryCode {
  if (category && category in INCIDENTAL_EXPENSE_COST_CATEGORIES) {
    return INCIDENTAL_EXPENSE_COST_CATEGORIES[category]!;
  }
  if (options?.strict) {
    throw new BadRequestException("该零星费用分类不支持计入经营账");
  }
  return (
    OTHER_PROJECT_PAYMENT_CATEGORIES.find((item) => item.key === category)
      ?.costCategoryCode ?? "other_project_cost"
  );
}

export async function isActiveProjectParticipatingCompanyAt(
  tx: {
    projectParticipatingCompany?: {
      findFirst?: (args: unknown) => Promise<{ id: string } | null>;
    };
  },
  projectId: string,
  companyEntityId: string,
  occurredAt: Date
): Promise<boolean> {
  if (typeof tx.projectParticipatingCompany?.findFirst !== "function") {
    return true;
  }
  const day = new Date(`${chinaDateOnly(occurredAt)}T00:00:00.000Z`);
  const row = await tx.projectParticipatingCompany.findFirst({
    where: {
      projectId,
      companyEntityId,
      effectiveFrom: { lte: day },
      OR: [{ endedAt: null }, { endedAt: { gt: day } }]
    },
    select: { id: true }
  });
  return Boolean(row);
}

export interface EmployeeLoanAccountOperatingState {
  operatingCompanyByEntryId: Map<string, string | null>;
  operatingOpenByCompany: Map<string, bigint>;
  nonOperatingOpenCents: bigint;
}

export async function analyzeEmployeeLoanAccountOperatingState(
  tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
  account: {
    id: string;
    projectId: string | null;
    companyEntityId: string | null;
  },
  entries: ReadonlyArray<
    Pick<
      EmployeeProjectLoanEntryRow,
      | "id"
      | "loanAccountId"
      | "entryType"
      | "amountCents"
      | "sourceOfflineBackfillId"
      | "sourceReservationId"
      | "reversalOfEntryId"
      | "fundingChannel"
      | "fundAccountId"
      | "occurredAt"
    > & { sequenceNo?: bigint | number }
  >
): Promise<EmployeeLoanAccountOperatingState> {
  const operatingCompanyByEntryId = new Map<string, string | null>();
  const operatingOpenByCompany = new Map<string, bigint>();
  let nonOperatingOpenCents = 0n;
  if (!account.projectId || !entries.length) {
    return {
      operatingCompanyByEntryId,
      operatingOpenByCompany,
      nonOperatingOpenCents
    };
  }
  const projectId = account.projectId;
  const fundAccountIds = [
    ...new Set(
      entries
        .map((entry) => entry.fundAccountId)
        .filter((id): id is string => typeof id === "string" && id.length > 0)
    )
  ];
  const fundAccountById = new Map<
    string,
    { kind: string; companyEntityId: string | null }
  >();
  if (
    fundAccountIds.length > 0 &&
    typeof tx.registeredFundAccount?.findMany === "function"
  ) {
    const accounts = await tx.registeredFundAccount.findMany({
      where: { id: { in: fundAccountIds } },
      select: { id: true, kind: true, companyEntityId: true }
    });
    for (const acc of accounts) {
      fundAccountById.set(acc.id, {
        kind: acc.kind,
        companyEntityId: acc.companyEntityId
      });
    }
  } else if (
    fundAccountIds.length > 0 &&
    typeof tx.registeredFundAccount?.findUnique === "function"
  ) {
    for (const fundAccountId of fundAccountIds) {
      const acc = await tx.registeredFundAccount.findUnique({
        where: { id: fundAccountId },
        select: { kind: true, companyEntityId: true }
      });
      if (acc) fundAccountById.set(fundAccountId, acc);
    }
  }

  const reservationIds = [
    ...new Set(
      entries
        .filter((entry) => entry.entryType === "offset" && entry.sourceReservationId)
        .map((entry) => entry.sourceReservationId!)
    )
  ];
  const loanEntryIdByReservationId = new Map<string, string | null>();
  if (
    reservationIds.length > 0 &&
    typeof tx.expenseLoanOffsetReservation?.findMany === "function"
  ) {
    const reservations = await tx.expenseLoanOffsetReservation.findMany({
      where: { id: { in: reservationIds } },
      select: { id: true, loanEntryId: true }
    });
    for (const res of reservations) {
      loanEntryIdByReservationId.set(res.id, res.loanEntryId ?? null);
    }
  } else if (
    reservationIds.length > 0 &&
    typeof tx.expenseLoanOffsetReservation?.findUnique === "function"
  ) {
    for (const resId of reservationIds) {
      const res = await tx.expenseLoanOffsetReservation.findUnique({
        where: { id: resId },
        select: { loanEntryId: true }
      });
      loanEntryIdByReservationId.set(resId, res?.loanEntryId ?? null);
    }
  }

  const participationCache = new Map<string, boolean>();
  const isParticipating = async (
    companyId: string,
    occurredAt: Date
  ): Promise<boolean> => {
    const key = `${companyId}:${chinaDateOnly(occurredAt)}`;
    const cached = participationCache.get(key);
    if (cached !== undefined) return cached;
    const active = await isActiveProjectParticipatingCompanyAt(
      tx as unknown as {
        projectParticipatingCompany?: {
          findFirst?: (args: unknown) => Promise<{ id: string } | null>;
        };
      },
      projectId,
      companyId,
      occurredAt
    );
    participationCache.set(key, active);
    return active;
  };

  const resolveEntryRawCompanyId = (
    entry: (typeof entries)[number]
  ): string | null => {
    if (entry.fundingChannel === "public_cash") return null;
    if (entry.fundAccountId) {
      const fundAcc = fundAccountById.get(entry.fundAccountId);
      if (!fundAcc || fundAcc.kind !== "company" || !fundAcc.companyEntityId) {
        return null;
      }
      return fundAcc.companyEntityId;
    }
    return account.companyEntityId ?? null;
  };

  const ordered = [...entries].sort((left, right) => {
    const leftSeq = left.sequenceNo !== undefined ? BigInt(left.sequenceNo) : null;
    const rightSeq = right.sequenceNo !== undefined ? BigInt(right.sequenceNo) : null;
    if (leftSeq !== null && rightSeq !== null && leftSeq !== rightSeq) {
      return leftSeq < rightSeq ? -1 : 1;
    }
    const timeDiff = left.occurredAt.getTime() - right.occurredAt.getTime();
    if (timeDiff !== 0) return timeDiff;
    return left.id.localeCompare(right.id);
  });

  const disbOperatingCompanyById = new Map<string, string | null>();
  for (const entry of ordered) {
    if (entry.entryType === "disbursement") {
      if (entry.sourceOfflineBackfillId || entry.fundingChannel === "public_cash") {
        disbOperatingCompanyById.set(entry.id, null);
        operatingCompanyByEntryId.set(entry.id, null);
        nonOperatingOpenCents += entry.amountCents;
        continue;
      }
      const companyId = resolveEntryRawCompanyId(entry);
      if (companyId && (await isParticipating(companyId, entry.occurredAt))) {
        disbOperatingCompanyById.set(entry.id, companyId);
        operatingCompanyByEntryId.set(entry.id, companyId);
        operatingOpenByCompany.set(
          companyId,
          (operatingOpenByCompany.get(companyId) ?? 0n) + entry.amountCents
        );
      } else {
        disbOperatingCompanyById.set(entry.id, null);
        operatingCompanyByEntryId.set(entry.id, null);
        nonOperatingOpenCents += entry.amountCents;
      }
      continue;
    }

    if (entry.entryType === "offset") {
      let resolvedCompanyId: string | null = null;
      if (entry.sourceReservationId) {
        const loanEntryId =
          loanEntryIdByReservationId.get(entry.sourceReservationId) ?? null;
        if (loanEntryId) {
          const sourceCompanyId = disbOperatingCompanyById.get(loanEntryId) ?? null;
          if (
            sourceCompanyId &&
            (await isParticipating(sourceCompanyId, entry.occurredAt))
          ) {
            resolvedCompanyId = sourceCompanyId;
          }
        }
      } else if (
        account.companyEntityId &&
        (await isParticipating(account.companyEntityId, entry.occurredAt))
      ) {
        const hasDisbursements = disbOperatingCompanyById.size > 0;
        if (
          !hasDisbursements ||
          (operatingOpenByCompany.get(account.companyEntityId) ?? 0n) >=
            entry.amountCents
        ) {
          resolvedCompanyId = account.companyEntityId;
        }
      }

      if (resolvedCompanyId) {
        const currentOpen = operatingOpenByCompany.get(resolvedCompanyId) ?? 0n;
        operatingOpenByCompany.set(
          resolvedCompanyId,
          currentOpen > entry.amountCents ? currentOpen - entry.amountCents : 0n
        );
        operatingCompanyByEntryId.set(entry.id, resolvedCompanyId);
      } else {
        nonOperatingOpenCents =
          nonOperatingOpenCents > entry.amountCents
            ? nonOperatingOpenCents - entry.amountCents
            : 0n;
        operatingCompanyByEntryId.set(entry.id, null);
      }
      continue;
    }

    if (entry.entryType === "repayment") {
      const repCompanyId = resolveEntryRawCompanyId(entry);
      const companyOpen = repCompanyId
        ? operatingOpenByCompany.get(repCompanyId) ?? 0n
        : 0n;
      if (
        repCompanyId &&
        companyOpen >= entry.amountCents &&
        (await isParticipating(repCompanyId, entry.occurredAt))
      ) {
        operatingOpenByCompany.set(repCompanyId, companyOpen - entry.amountCents);
        operatingCompanyByEntryId.set(entry.id, repCompanyId);
      } else {
        nonOperatingOpenCents =
          nonOperatingOpenCents > entry.amountCents
            ? nonOperatingOpenCents - entry.amountCents
            : 0n;
        operatingCompanyByEntryId.set(entry.id, null);
      }
      continue;
    }

    if (entry.entryType === "reversal") {
      const origCompanyId = entry.reversalOfEntryId
        ? operatingCompanyByEntryId.get(entry.reversalOfEntryId) ?? null
        : null;
      if (origCompanyId) {
        operatingOpenByCompany.set(
          origCompanyId,
          (operatingOpenByCompany.get(origCompanyId) ?? 0n) + entry.amountCents
        );
        operatingCompanyByEntryId.set(entry.id, origCompanyId);
      } else {
        nonOperatingOpenCents += entry.amountCents;
        operatingCompanyByEntryId.set(entry.id, null);
      }
    }
  }

  return {
    operatingCompanyByEntryId,
    operatingOpenByCompany,
    nonOperatingOpenCents
  };
}

const APPROVED_EXPENSE_CLAIM_STATUSES = [
  "approved_pending_payment",
  "partially_paid",
  "paid",
  "offset_completed"
] as const;

const LOAN_ENTRY_TYPES = [
  "disbursement",
  "offset",
  "repayment",
  "reversal"
] as const;

type ExpenseClaimApprovalRow = {
  id: string;
  code: string;
  claimType: string;
  incidentalExpenseCategory: string | null;
  actualPurchaseBatchId: string | null;
  projectId: string | null;
  companyEntityId: string | null;
  costBearingCompanySpecified: boolean;
  costBearingCompanyEntityId: string | null;
  applicantUserId: string | null;
  applicantNameSnapshot: string;
  applicantPhoneSnapshot: string | null;
  payeeNameSnapshot: string | null;
  requestedAmountCents: bigint;
  requestedAmountYuan?: Prisma.Decimal | null;
  companyPayableAmountCents: bigint;
  voidedRemainingAmountCents?: bigint;
  closedShortAt?: Date | null;
  closedShortByUserId?: string | null;
  closedShortReason?: string | null;
  approvedAt: Date | null;
  status?: string;
};

export interface ExpenseClaimVoidRemainingOperatingSnapshotParams {
  claim: {
    id: string;
    code: string;
    claimType: string;
    projectId: string;
    companyEntityId: string | null;
    costBearingCompanySpecified?: boolean;
    costBearingCompanyEntityId?: string | null;
    actualPurchaseBatchId?: string | null;
    incidentalExpenseCategory?: string | null;
    applicantUserId: string | null;
    applicantNameSnapshot: string;
    applicantPhoneSnapshot?: string | null;
    payeeNameSnapshot?: string | null;
  };
  originalFact: {
    id: string;
    operatingLedgerEffectiveDateSnapshot: Date;
    affiliateAssignmentId: string;
    affiliateBusinessPartyVersionId: string;
    affiliateNameSnapshot: string;
    affiliateCreditCodeSnapshot?: string | null;
  };
  voidedCents: bigint;
  actorUserId: string;
  reason: string;
  confirmedAt: Date;
  sourceBusinessId?: string;
  reimbursementLines?: ReadonlyArray<{
    expenseCategory: string;
    amountCents: bigint;
  }>;
}

function reimbursementCostCategoryForLine(categoryName: string): PrimaryCostCategoryCode {
  return categoryName === "零星材料"
    ? "material"
    : categoryName === "零星机械"
      ? "machinery_and_rental"
      : categoryName === "零星人工"
        ? "crew_and_labor"
        : "project_daily_expense";
}

function allocateVoidRemainingByCostCategory(
  voidedCents: bigint,
  reimbursementLines: ReadonlyArray<{ expenseCategory: string; amountCents: bigint }>
): Array<{ costCategoryCode: PrimaryCostCategoryCode; amountCents: bigint }> {
  const weightByCategory = new Map<PrimaryCostCategoryCode, bigint>();
  let totalWeight = 0n;
  for (const line of reimbursementLines) {
    if (line.amountCents <= 0n) continue;
    const code = reimbursementCostCategoryForLine(line.expenseCategory);
    weightByCategory.set(code, (weightByCategory.get(code) ?? 0n) + line.amountCents);
    totalWeight += line.amountCents;
  }
  if (totalWeight <= 0n || weightByCategory.size === 0) {
    return [];
  }
  const entries = [...weightByCategory.entries()];
  if (entries.length === 1) {
    return [{ costCategoryCode: entries[0]![0], amountCents: voidedCents }];
  }
  const allocated: Array<{ costCategoryCode: PrimaryCostCategoryCode; amountCents: bigint }> = [];
  let remaining = voidedCents;
  for (let i = 0; i < entries.length; i += 1) {
    const [code, weight] = entries[i]!;
    const share =
      i === entries.length - 1
        ? remaining
        : (voidedCents * weight) / totalWeight;
    const clamped = share > remaining ? remaining : share;
    remaining -= clamped;
    if (clamped > 0n) {
      allocated.push({ costCategoryCode: code, amountCents: clamped });
    }
  }
  return allocated;
}

export function buildExpenseClaimVoidRemainingOperatingSnapshot(
  params: ExpenseClaimVoidRemainingOperatingSnapshotParams
): OperatingSourceSnapshot {
  const { claim, originalFact, voidedCents, actorUserId, reason, confirmedAt } = params;
  const correctionBusinessId = params.sourceBusinessId ?? `${claim.id}:void_remaining`;
  const rawBreakdown =
    claim.claimType === "reimbursement" && params.reimbursementLines?.length
      ? allocateVoidRemainingByCostCategory(voidedCents, params.reimbursementLines)
      : [];
  const costCategoryBreakdown = rawBreakdown.some(
    (item) => item.costCategoryCode !== "project_daily_expense"
  )
    ? rawBreakdown
    : [];
  return {
    projectId: claim.projectId,
    sourceType: EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE,
    sourceBusinessId: correctionBusinessId,
    sourceBusinessCode:
      correctionBusinessId === `${claim.id}:void_remaining`
        ? `${claim.code}/作废余款`
        : `${claim.code}/作废余款/${correctionBusinessId.slice(`${claim.id}:void_remaining:`.length)}`,
    sourceVersion: 2,
    status: "confirmed",
    sourceSnapshot: sourceJson({
      formalStatus: "confirmed",
      correctionKind: "void_remaining",
      claimId: claim.id,
      claimType: claim.claimType,
      incidentalExpenseCategory: claim.incidentalExpenseCategory ?? null,
      actualPurchaseBatchId: claim.actualPurchaseBatchId ?? null,
      companyEntityId: claim.companyEntityId ?? null,
      ...(claim.costBearingCompanySpecified
        ? { costBearingCompanyEntityId: claim.costBearingCompanyEntityId ?? null }
        : {}),
      ...(costCategoryBreakdown.length > 0
        ? {
            costCategoryBreakdown: costCategoryBreakdown.map((item) => ({
              costCategoryCode: item.costCategoryCode,
              amountCents: item.amountCents.toString()
            }))
          }
        : {}),
      applicantUserId: claim.applicantUserId,
      applicantNameSnapshot: claim.applicantNameSnapshot,
      applicantPhoneSnapshot: claim.applicantPhoneSnapshot ?? null,
      payeeNameSnapshot: claim.payeeNameSnapshot?.trim() || claim.applicantNameSnapshot,
      originalOperatingFactId: originalFact.id,
      voidedRemainingAmountCents: voidedCents.toString(),
      reason,
      confirmedAt: confirmedAt.toISOString(),
      confirmedByUserId: actorUserId,
      operatingLedgerEffectiveDate:
        originalFact.operatingLedgerEffectiveDateSnapshot.toISOString(),
      affiliate: {
        assignmentId: originalFact.affiliateAssignmentId,
        businessPartyVersionId: originalFact.affiliateBusinessPartyVersionId,
        name: originalFact.affiliateNameSnapshot,
        ...(originalFact.affiliateCreditCodeSnapshot
          ? { creditCode: originalFact.affiliateCreditCodeSnapshot }
          : {})
      }
    })
  };
}

type ExpenseClaimPaymentExecutionRow = {
  id: string;
  expenseClaimId: string;
  amountCents: bigint;
  paidAt: Date;
  paymentMethod: string;
  voucherFileId: string | null;
  paymentBatchId?: string | null;
  paymentBatch?: { id: string; code: string; voucherFileId: string } | null;
  recordedByUserId: string;
  note: string | null;
  createdAt: Date;
};

type EmployeeProjectLoanEntryRow = {
  id: string;
  loanAccountId: string;
  entryType: string;
  amountCents: bigint;
  balanceDeltaCents: bigint;
  sourceExpenseClaimId: string | null;
  sourceOfflineBackfillId?: string | null;
  sourceRepaymentId: string | null;
  sourceReservationId: string | null;
  reversalOfEntryId: string | null;
  voucherFileId: string | null;
  paymentMethod: string | null;
  fundingChannel: string | null;
  fundAccountId: string | null;
  openingTreatment?: string;
  occurredAt: Date;
  createdByUserId: string;
  note: string | null;
  createdAt: Date;
};

type EmployeeProjectLoanAccountRow = {
  id: string;
  projectId: string | null;
  userId: string | null;
  borrowerKind?: string;
  borrowerKey?: string;
  borrowerNameSnapshot?: string | null;
  companyEntityId: string | null;
};

export class ExpenseClaimApprovalOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = EXPENSE_CLAIM_APPROVAL_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const rows = await tx.expenseClaim.findMany({
      where: {
        projectId,
        claimType: { in: ["reimbursement", "incidental_expense"] },
        approvedAt: { not: null },
        OR: [
          { status: { in: [...APPROVED_EXPENSE_CLAIM_STATUSES] } },
          {
            status: "voided",
            voidedRemainingAmountCents: { gt: 0n },
            closedShortAt: { not: null }
          }
        ]
      },
      select: expenseClaimApprovalSelect(),
      orderBy: [{ approvedAt: "asc" }, { id: "asc" }]
    });
    const snapshots: OperatingSourceSnapshot[] = [];
    const claimById = new Map<string, ExpenseClaimApprovalRow>();
    for (const rawRow of rows) {
      const row = rawRow as ExpenseClaimApprovalRow;
      claimById.set(row.id, row);
      snapshots.push(await this.snapshot(tx, row));
    }

    const persistedCorrectionFacts =
      rows.length > 0 && typeof tx.operatingFact?.findMany === "function"
        ? await tx.operatingFact.findMany({
            where: {
              projectId,
              sourceType: this.sourceType,
              entryKind: "correction",
              status: "confirmed"
            },
            orderBy: [{ confirmedAt: "asc" }, { id: "asc" }]
          })
        : [];
    const claimsWithPersistedVoidRemaining = new Set<string>();
    for (const fact of persistedCorrectionFacts) {
      const claimId = extractClaimIdFromCorrectionBusinessId(fact.sourceBusinessId);
      if (!claimId) continue;
      const row = claimById.get(claimId);
      if (!row) continue;
      const reconstructed = this.reconstructPersistedCorrectionSnapshot(fact, row);
      if (!reconstructed) continue;
      if (isVoidRemainingBusinessId(fact.sourceBusinessId)) {
        claimsWithPersistedVoidRemaining.add(claimId);
      }
      snapshots.push(reconstructed);
    }

    for (const rawRow of rows) {
      const row = rawRow as ExpenseClaimApprovalRow;
      if (claimsWithPersistedVoidRemaining.has(row.id)) continue;
      const correction = await this.voidRemainingSnapshot(tx, row);
      if (correction) snapshots.push(correction);
    }
    return snapshots;
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const isVoidRemaining = isVoidRemainingBusinessId(locator.sourceBusinessId);
    const isAmountCorrection = locator.sourceBusinessId.includes(":correction:");
    const claimId =
      extractClaimIdFromCorrectionBusinessId(locator.sourceBusinessId) ??
      locator.sourceBusinessId;
    const row = await tx.expenseClaim.findUnique({
      where: { id: claimId },
      select: expenseClaimApprovalSelect()
    });
    if (!row) return null;
    const typedRow = row as ExpenseClaimApprovalRow;
    const isApprovedOrVoidedAfterApproval =
      APPROVED_EXPENSE_CLAIM_STATUSES.includes(
        row.status as (typeof APPROVED_EXPENSE_CLAIM_STATUSES)[number]
      ) ||
      (row.status === "voided" &&
        (typedRow.voidedRemainingAmountCents ?? 0n) > 0n &&
        typedRow.closedShortAt != null);
    if (
      row.projectId !== locator.projectId ||
      !["reimbursement", "incidental_expense"].includes(row.claimType) ||
      !isApprovedOrVoidedAfterApproval ||
      !row.approvedAt
    ) {
      return null;
    }
    if (isAmountCorrection) {
      if (typeof tx.operatingFact?.findUnique !== "function") return null;
      const persisted = await tx.operatingFact.findUnique({
        where: {
          sourceType_sourceBusinessId: {
            sourceType: this.sourceType,
            sourceBusinessId: locator.sourceBusinessId
          }
        }
      });
      if (!persisted || persisted.projectId !== locator.projectId) return null;
      return this.reconstructPersistedCorrectionSnapshot(persisted, typedRow);
    }
    if (isVoidRemaining) {
      if (typeof tx.operatingFact?.findUnique === "function") {
        const persisted = await tx.operatingFact.findUnique({
          where: {
            sourceType_sourceBusinessId: {
              sourceType: this.sourceType,
              sourceBusinessId: locator.sourceBusinessId
            }
          }
        });
        if (
          persisted &&
          persisted.projectId === locator.projectId &&
          persisted.entryKind === "correction"
        ) {
          const reconstructed = this.reconstructPersistedCorrectionSnapshot(
            persisted,
            typedRow
          );
          if (reconstructed) return reconstructed;
        }
      }
      if (locator.sourceBusinessId !== `${claimId}:void_remaining`) {
        return null;
      }
      return this.voidRemainingSnapshot(tx, typedRow);
    }
    return this.snapshot(tx, typedRow);
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "费用确认正式来源");
    if (source.correctionKind === "void_remaining") {
      return this.toVoidRemainingCorrectionFactInput(snapshot, source);
    }
    if (
      source.correctionKind === "amount_correction" ||
      snapshot.sourceBusinessId.includes(":correction:")
    ) {
      return this.toAmountCorrectionFactInput(snapshot, source);
    }
    const affiliate = frozenAffiliateFromJson(source, "费用确认");
    const occurredAt = requiredJsonDate(source, "approvedAt", "费用确认");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "费用确认");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "费用确认"
    );
    const amountCents = requiredJsonMoney(source, "requestedAmountCents", "费用确认");
    const payableCents = requiredJsonMoney(
      source,
      "companyPayableAmountCents",
      "费用确认"
    );
    const companyId = source.costBearingCompanyEntityId === null
      ? null
      : source.costBearingCompanyEntityId !== undefined
        ? requiredJsonText(source, "costBearingCompanyEntityId", "费用确认")
        : typeof source.companyEntityId === "string" && source.companyEntityId.trim()
          ? source.companyEntityId.trim()
          : null;
    const company: OperatingSubjectReference | null = companyId ? { kind: "participating_company", id: companyId } : null;
    const claimType = requiredJsonText(source, "claimType", "费用确认");
    const payee = claimPayee(source, claimType, "费用确认");
    const batchLinked = typeof source.actualPurchaseBatchId === "string" && source.actualPurchaseBatchId.trim().length > 0;
    const exactHeader = claimType === "reimbursement" && !batchLinked && typeof source.requestedAmountYuan === "string"
      ? positiveSourceAmount(source.requestedAmountYuan) : null;
    // A cent-exact cost already round-trips through the established cash-link protocol.
    const lines = source.reimbursementLines;
    const exactAmountYuan = exactHeader && Array.isArray(lines) && lines.some((entry) => {
      const line = requiredJsonRecord(entry, "报销费用明细");
      return positiveSourceAmount(requiredJsonText(line, "amountYuan", "报销费用明细")) !==
        businessAmountFromLegacyCents(requiredJsonMoney(line, "amountCents", "报销费用明细"));
    }) ? exactHeader : null;
    const effectivePayableCents =
      claimType === "incidental_expense" && payableCents > amountCents
        ? amountCents
        : payableCents;
    if ((exactAmountYuan === null && amountCents <= 0n) ||
      (exactHeader !== null && businessAmountToLegacyCents(exactHeader) !== amountCents.toString()) ||
      payableCents < 0n ||
      (claimType !== "incidental_expense" && payableCents > amountCents)) {
      throw new BadRequestException("费用确认金额或待付金额不正确");
    }
    const impacts = batchLinked ? []
      : claimType === "reimbursement"
        ? reimbursementCostImpacts(snapshot, source, company, amountCents, exactAmountYuan)
        : incidentalCostImpacts(snapshot, source, company, amountCents);
    if (effectivePayableCents > 0n) {
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable`,
        sourceImpactKey: "payable_increase",
        impactKind: "payable_increase",
        ...expenseOperatingMoney(effectivePayableCents, exactAmountYuan ? businessAmountFromLegacyCents(effectivePayableCents) : null),
        direction: "increase",
        subjectRole: "payee",
        subject: payee,
        description:
          claimType === "reimbursement"
            ? "费用确认形成员工待补付"
            : "零星费用确认形成下游应付"
      });
    }
    return {
      entryKind: "original",
      input: formalInput({
        snapshot,
        source,
        affiliate,
        occurredAt,
        confirmedAt,
        effectiveDate,
        amountCents,
        exactAmountYuan,
        confirmedByUserId: requiredJsonText(source, "confirmedByUserId", "费用确认"),
        factKind: "expense",
        direction: "outflow",
        subjects: company
          ? {
              costBearingCompany: company,
              ...(effectivePayableCents > 0n ? { debtor: company } : {})
            }
          : {},
        impacts,
        basisSnapshot: sourceJson({
          authority: "approved_expense_claim",
          claimType
        })
      })
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: ExpenseClaimApprovalRow
  ): Promise<OperatingSourceSnapshot> {
    if (!row.projectId || !row.approvedAt) {
      throw new BadRequestException("费用确认缺少项目或批准时间");
    }
    const [lines, instance, effectiveDate] = await Promise.all([
      tx.expenseClaimLine.findMany({
        where: { expenseClaimId: row.id },
        select: {
          id: true,
          sortOrder: true,
          expenseCategory: true,
          occurredOn: true,
          purpose: true,
          amountCents: true,
          amountYuan: true
        },
        orderBy: { sortOrder: "asc" }
      }),
      tx.approvalInstance.findFirst({
        where: {
          businessType: "expense_claim",
          businessId: row.id,
          status: "approved"
        },
        select: { id: true }
      }),
      readOperatingLedgerEffectiveDate(tx, row.projectId)
    ]);
    if (!instance) throw new BadRequestException("费用确认缺少已完成审批实例");
    const [confirmation, affiliate] = await Promise.all([
      tx.approvalActionLog.findFirst({
        where: { approvalInstanceId: instance.id, action: "approve" },
        select: { actorUserId: true, createdAt: true },
        orderBy: { createdAt: "desc" }
      }),
      readAffiliateSnapshot(tx, {
        projectId: row.projectId,
        occurredAt: row.approvedAt
      })
    ]);
    if (!confirmation) throw new BadRequestException("费用确认缺少冻结终审记录");
    if (row.claimType === "reimbursement" && !lines.length) {
      throw new BadRequestException("报销确认缺少费用明细");
    }
    if (
      row.claimType === "incidental_expense" &&
      (!row.incidentalExpenseCategory || !row.payeeNameSnapshot?.trim())
    ) {
      throw new BadRequestException("零星费用确认缺少受控分类或收款对象");
    }
    return {
      projectId: row.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: row.id,
      sourceBusinessCode: row.code,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        claimType: row.claimType,
        incidentalExpenseCategory: row.incidentalExpenseCategory,
        actualPurchaseBatchId: row.actualPurchaseBatchId,
        companyEntityId: row.companyEntityId,
        ...(row.costBearingCompanySpecified ? { costBearingCompanyEntityId: row.costBearingCompanyEntityId } : {}),
        applicantUserId: row.applicantUserId,
        applicantNameSnapshot: row.applicantNameSnapshot,
        applicantPhoneSnapshot: row.applicantPhoneSnapshot,
        payeeNameSnapshot: row.payeeNameSnapshot,
        requestedAmountCents: row.requestedAmountCents.toString(),
        ...(row.requestedAmountYuan == null ? {} : { requestedAmountYuan: row.requestedAmountYuan.toFixed(4) }),
        // 零星费用/无合同直接付款审批通过时应付等于原批准金额；报销事后作废未付余额时会扣减 companyPayableAmountCents，重放原审批事实时应加回 voidedRemainingAmountCents 恢复原批准口径
        companyPayableAmountCents:
          row.claimType === "incidental_expense"
            ? row.requestedAmountCents.toString()
            : (row.companyPayableAmountCents + (row.voidedRemainingAmountCents ?? 0n)).toString(),
        approvedAt: row.approvedAt.toISOString(),
        confirmedByUserId: confirmation.actorUserId,
        confirmedAt: confirmation.createdAt.toISOString(),
        reimbursementLines: lines.map((line) => ({
          id: line.id,
          sortOrder: String(line.sortOrder),
          expenseCategory: line.expenseCategory,
          occurredOn: line.occurredOn.toISOString(),
          purpose: line.purpose,
          amountCents: line.amountCents.toString(),
          ...(line.amountYuan == null ? {} : { amountYuan: line.amountYuan.toFixed(4) })
        })),
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }

  private async voidRemainingSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: ExpenseClaimApprovalRow
  ): Promise<OperatingSourceSnapshot | null> {
    const voidedCents = row.voidedRemainingAmountCents ?? 0n;
    if (
      !row.projectId ||
      voidedCents <= 0n ||
      !row.closedShortAt ||
      !row.closedShortByUserId ||
      typeof tx.operatingFact?.findUnique !== "function"
    ) {
      return null;
    }
    const original = await tx.operatingFact.findUnique({
      where: {
        sourceType_sourceBusinessId: {
          sourceType: this.sourceType,
          sourceBusinessId: row.id
        }
      },
      select: {
        id: true,
        operatingLedgerEffectiveDateSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        affiliateCreditCodeSnapshot: true
      }
    });
    if (
      !original ||
      !original.affiliateAssignmentId ||
      !original.affiliateBusinessPartyVersionId ||
      !original.affiliateNameSnapshot
    ) {
      return null;
    }
    const reimbursementLines =
      row.claimType === "reimbursement" &&
      typeof tx.expenseClaimLine?.findMany === "function"
        ? await tx.expenseClaimLine.findMany({
            where: { expenseClaimId: row.id },
            select: { expenseCategory: true, amountCents: true },
            orderBy: { sortOrder: "asc" }
          })
        : undefined;
    return buildExpenseClaimVoidRemainingOperatingSnapshot({
      claim: {
        id: row.id,
        code: row.code,
        claimType: row.claimType,
        projectId: row.projectId,
        companyEntityId: row.companyEntityId,
        costBearingCompanySpecified: row.costBearingCompanySpecified,
        costBearingCompanyEntityId: row.costBearingCompanyEntityId,
        actualPurchaseBatchId: row.actualPurchaseBatchId,
        incidentalExpenseCategory: row.incidentalExpenseCategory,
        applicantUserId: row.applicantUserId,
        applicantNameSnapshot: row.applicantNameSnapshot,
        applicantPhoneSnapshot: row.applicantPhoneSnapshot,
        payeeNameSnapshot: row.payeeNameSnapshot
      },
      originalFact: {
        id: original.id,
        operatingLedgerEffectiveDateSnapshot: original.operatingLedgerEffectiveDateSnapshot,
        affiliateAssignmentId: original.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: original.affiliateBusinessPartyVersionId,
        affiliateNameSnapshot: original.affiliateNameSnapshot,
        affiliateCreditCodeSnapshot: original.affiliateCreditCodeSnapshot
      },
      voidedCents,
      actorUserId: row.closedShortByUserId,
      reason: row.closedShortReason?.trim() ?? "",
      confirmedAt: row.closedShortAt,
      reimbursementLines
    });
  }

  private toVoidRemainingCorrectionFactInput(
    snapshot: OperatingSourceSnapshot,
    source: Record<string, Prisma.InputJsonValue>
  ): OperatingSourceFactInput {
    const affiliate = frozenAffiliateFromJson(source, "费用作废余款更正");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "费用作废余款更正");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "费用作废余款更正"
    );
    const voidedCents = requiredJsonMoney(
      source,
      "voidedRemainingAmountCents",
      "费用作废余款更正"
    );
    if (voidedCents <= 0n) {
      throw new BadRequestException("费用作废余款更正金额必须大于 0");
    }
    const claimId = requiredJsonText(source, "claimId", "费用作废余款更正");
    const claimType = requiredJsonText(source, "claimType", "费用作废余款更正");
    const originalOperatingFactId = requiredJsonText(
      source,
      "originalOperatingFactId",
      "费用作废余款更正"
    );
    const companyId =
      source.costBearingCompanyEntityId === null
        ? null
        : source.costBearingCompanyEntityId !== undefined
          ? requiredJsonText(source, "costBearingCompanyEntityId", "费用作废余款更正")
          : typeof source.companyEntityId === "string" && source.companyEntityId.trim()
            ? source.companyEntityId.trim()
            : null;
    const company: OperatingSubjectReference | null = companyId
      ? { kind: "participating_company", id: companyId }
      : null;
    const payee = claimPayee(source, claimType, "费用作废余款更正");
    const batchLinked =
      typeof source.actualPurchaseBatchId === "string" &&
      source.actualPurchaseBatchId.trim().length > 0;
    const incidentalCategory =
      typeof source.incidentalExpenseCategory === "string"
        ? source.incidentalExpenseCategory
        : null;
    const costCategoryCode: PrimaryCostCategoryCode =
      claimType === "incidental_expense"
        ? resolveIncidentalExpenseCostCategoryCode(incidentalCategory)
        : "project_daily_expense";
    const parsedBreakdown: Array<{ costCategoryCode: PrimaryCostCategoryCode; amountCents: bigint }> = [];
    if (Array.isArray(source.costCategoryBreakdown)) {
      let sumBreakdown = 0n;
      let valid = true;
      for (const rawItem of source.costCategoryBreakdown) {
        if (!rawItem || typeof rawItem !== "object" || Array.isArray(rawItem)) {
          valid = false;
          break;
        }
        const item = rawItem as Record<string, Prisma.InputJsonValue>;
        const code = typeof item.costCategoryCode === "string" ? item.costCategoryCode.trim() : "";
        const rawAmt = typeof item.amountCents === "string" ? item.amountCents.trim() : "";
        if (!code || !/^\d+$/u.test(rawAmt)) {
          valid = false;
          break;
        }
        const amt = BigInt(rawAmt);
        if (amt <= 0n) {
          valid = false;
          break;
        }
        sumBreakdown += amt;
        parsedBreakdown.push({
          costCategoryCode: code as PrimaryCostCategoryCode,
          amountCents: amt
        });
      }
      if (!valid || sumBreakdown !== voidedCents) {
        parsedBreakdown.length = 0;
      }
    }

    const impacts: OperatingImpactInput[] = [];
    if (!batchLinked) {
      if (parsedBreakdown.length > 1) {
        for (const item of parsedBreakdown) {
          impacts.push({
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost:${item.costCategoryCode}`,
            sourceImpactKey: `confirmed_cost:${item.costCategoryCode}`,
            impactKind: "confirmed_cost",
            amountCents: item.amountCents,
            direction: "decrease",
            ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
            costCategoryCode: item.costCategoryCode,
            description: "作废费用未付余额调减项目成本"
          });
        }
      } else {
        const effectiveCostCategoryCode =
          parsedBreakdown.length === 1
            ? parsedBreakdown[0]!.costCategoryCode
            : costCategoryCode;
        impacts.push({
          idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
          sourceImpactKey: "confirmed_cost",
          impactKind: "confirmed_cost",
          amountCents: voidedCents,
          direction: "decrease",
          ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
          costCategoryCode: effectiveCostCategoryCode,
          description: "作废费用未付余额调减项目成本"
        });
      }
    }
    impacts.push({
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable`,
      sourceImpactKey: "payable",
      impactKind: "payable_decrease",
      amountCents: voidedCents,
      direction: "decrease",
      subjectRole: "payee",
      subject: payee,
      description: "作废费用未付余额减少待付应付"
    });

    return {
      entryKind: "correction",
      input: formalInput({
        snapshot,
        source,
        affiliate,
        occurredAt: confirmedAt,
        confirmedAt,
        effectiveDate,
        amountCents: voidedCents,
        confirmedByUserId: requiredJsonText(source, "confirmedByUserId", "费用作废余款更正"),
        factKind: "expense",
        direction: "inflow",
        adjustsFactId: originalOperatingFactId,
        subjects: { ...(company ? { costBearingCompany: company, debtor: company } : {}), payee },
        impacts,
        basisSnapshot: sourceJson({
          authority: "expense_claim_void_remaining",
          claimId,
          voidedRemainingAmountCents: voidedCents.toString()
        })
      })
    };
  }

  private toAmountCorrectionFactInput(
    snapshot: OperatingSourceSnapshot,
    source: Record<string, Prisma.InputJsonValue>
  ): OperatingSourceFactInput {
    const affiliate = frozenAffiliateFromJson(source, "费用金额更正");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "费用金额更正");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "费用金额更正"
    );
    const originalAmountCents = requiredJsonMoney(
      source,
      "originalAmountCents",
      "费用金额更正"
    );
    const correctedAmountCents = requiredJsonMoney(
      source,
      "correctedAmountCents",
      "费用金额更正"
    );
    const deltaCents = correctedAmountCents - originalAmountCents;
    if (deltaCents === 0n) {
      throw new BadRequestException("费用金额更正差额不能为 0");
    }
    const absoluteDeltaCents = deltaCents < 0n ? -deltaCents : deltaCents;
    const direction = deltaCents < 0n ? ("inflow" as const) : ("outflow" as const);
    const impactDirection =
      deltaCents < 0n ? ("decrease" as const) : ("increase" as const);
    const claimId = requiredJsonText(source, "claimId", "费用金额更正");
    const claimType =
      typeof source.claimType === "string" && source.claimType.trim()
        ? source.claimType.trim()
        : "incidental_expense";
    const originalOperatingFactId = requiredJsonText(
      source,
      "originalOperatingFactId",
      "费用金额更正"
    );
    const companyId =
      source.costBearingCompanyEntityId === null
        ? null
        : source.costBearingCompanyEntityId !== undefined
          ? requiredJsonText(source, "costBearingCompanyEntityId", "费用金额更正")
          : typeof source.companyEntityId === "string" && source.companyEntityId.trim()
            ? source.companyEntityId.trim()
            : null;
    const company: OperatingSubjectReference | null = companyId
      ? { kind: "participating_company", id: companyId }
      : null;
    const payee = claimPayee(source, claimType, "费用金额更正");
    const incidentalCategory =
      typeof source.incidentalExpenseCategory === "string"
        ? source.incidentalExpenseCategory
        : null;
    const costCategoryCode = resolveIncidentalExpenseCostCategoryCode(incidentalCategory);
    return {
      entryKind: "correction",
      input: formalInput({
        snapshot,
        source,
        affiliate,
        occurredAt: confirmedAt,
        confirmedAt,
        effectiveDate,
        amountCents: absoluteDeltaCents,
        confirmedByUserId: requiredJsonText(source, "confirmedByUserId", "费用金额更正"),
        factKind: "expense",
        direction,
        adjustsFactId: originalOperatingFactId,
        subjects: {
          ...(company ? { costBearingCompany: company, debtor: company } : {}),
          payee
        },
        impacts: [
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
            sourceImpactKey: "confirmed_cost",
            impactKind: "confirmed_cost",
            amountCents: absoluteDeltaCents,
            direction: impactDirection,
            ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
            costCategoryCode,
            description:
              deltaCents < 0n
                ? "其他项目付款更正调减项目成本"
                : "其他项目付款更正调增项目成本"
          },
          {
            idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable`,
            sourceImpactKey: "payable",
            impactKind: deltaCents < 0n ? "payable_decrease" : "payable_increase",
            amountCents: absoluteDeltaCents,
            direction: impactDirection,
            subjectRole: "payee",
            subject: payee,
            description:
              deltaCents < 0n
                ? "其他项目付款更正减少下游应付"
                : "其他项目付款更正增加下游应付"
          }
        ],
        basisSnapshot: sourceJson({
          authority: "other_project_payment_correction",
          claimId,
          originalAmountCents: originalAmountCents.toString(),
          correctedAmountCents: correctedAmountCents.toString()
        })
      })
    };
  }

  private reconstructPersistedCorrectionSnapshot(
    fact: {
      projectId: string;
      sourceType: string;
      sourceBusinessId: string;
      sourceBusinessCode: string;
      sourceVersion: number;
      adjustsFactId: string | null;
      confirmedAt: Date;
      confirmedByUserId: string;
      operatingLedgerEffectiveDateSnapshot: Date;
      affiliateAssignmentId: string | null;
      affiliateBusinessPartyVersionId: string | null;
      affiliateNameSnapshot: string | null;
      affiliateCreditCodeSnapshot: string | null;
      sourceSnapshot: Prisma.JsonValue;
    },
    row: ExpenseClaimApprovalRow
  ): OperatingSourceSnapshot | null {
    if (
      !fact.adjustsFactId ||
      !fact.affiliateAssignmentId ||
      !fact.affiliateBusinessPartyVersionId ||
      !fact.affiliateNameSnapshot
    ) {
      return null;
    }
    const rawSource =
      fact.sourceSnapshot &&
      typeof fact.sourceSnapshot === "object" &&
      !Array.isArray(fact.sourceSnapshot)
        ? (fact.sourceSnapshot as Record<string, Prisma.InputJsonValue>)
        : {};
    const affiliate = rawSource.affiliate ?? {
      assignmentId: fact.affiliateAssignmentId,
      businessPartyVersionId: fact.affiliateBusinessPartyVersionId,
      name: fact.affiliateNameSnapshot,
      ...(fact.affiliateCreditCodeSnapshot
        ? { creditCode: fact.affiliateCreditCodeSnapshot }
        : {})
    };
    const isVoid = isVoidRemainingBusinessId(fact.sourceBusinessId);
    const enrichedSource: Record<string, Prisma.InputJsonValue | null> = {
      ...rawSource,
      formalStatus: "confirmed",
      correctionKind: isVoid ? "void_remaining" : "amount_correction",
      claimId: row.id,
      claimType: (rawSource.claimType as string | undefined) ?? row.claimType,
      incidentalExpenseCategory:
        rawSource.incidentalExpenseCategory !== undefined
          ? rawSource.incidentalExpenseCategory
          : (row.incidentalExpenseCategory ?? null),
      companyEntityId:
        rawSource.companyEntityId !== undefined
          ? rawSource.companyEntityId
          : (row.companyEntityId ?? null),
      ...(rawSource.costBearingCompanyEntityId !== undefined
        ? {}
        : row.costBearingCompanySpecified
          ? { costBearingCompanyEntityId: row.costBearingCompanyEntityId ?? null }
          : {}),
      payeeNameSnapshot:
        (rawSource.payeeNameSnapshot as string | undefined) ??
        row.payeeNameSnapshot?.trim() ??
        row.applicantNameSnapshot,
      originalOperatingFactId:
        (rawSource.originalOperatingFactId as string | undefined) ??
        fact.adjustsFactId,
      confirmedAt:
        (rawSource.confirmedAt as string | undefined) ??
        fact.confirmedAt.toISOString(),
      confirmedByUserId:
        (rawSource.confirmedByUserId as string | undefined) ??
        fact.confirmedByUserId,
      operatingLedgerEffectiveDate:
        (rawSource.operatingLedgerEffectiveDate as string | undefined) ??
        fact.operatingLedgerEffectiveDateSnapshot.toISOString(),
      affiliate
    };
    return {
      projectId: fact.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: fact.sourceBusinessId,
      sourceBusinessCode: fact.sourceBusinessCode,
      sourceVersion: fact.sourceVersion,
      status: "confirmed",
      sourceSnapshot: sourceJson(enrichedSource)
    };
  }
}

export class ExpenseClaimPaymentExecutionOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const claims = await tx.expenseClaim.findMany({
      where: {
        projectId,
        claimType: { in: ["reimbursement", "incidental_expense"] }
      },
      select: { id: true }
    });
    if (!claims.length) return [];
    const rows = await tx.expenseClaimPaymentExecution.findMany({
      where: {
        expenseClaimId: { in: claims.map((claim) => claim.id) },
        status: "confirmed"
      },
      include: { paymentBatch: { select: { id: true, code: true, voucherFileId: true } } },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }]
    });
    return Promise.all(
      rows.map((row) => this.snapshot(tx, row as ExpenseClaimPaymentExecutionRow))
    );
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const row = await tx.expenseClaimPaymentExecution.findUnique({
      where: { id: locator.sourceBusinessId },
      include: { paymentBatch: { select: { id: true, code: true, voucherFileId: true } } }
    });
    if (!row || (row.status !== undefined && row.status !== "confirmed")) return null;
    const claim = await tx.expenseClaim.findUnique({
      where: { id: row.expenseClaimId },
      select: expenseClaimPaymentSelect()
    });
    if (
      !claim ||
      claim.projectId !== locator.projectId ||
      !["reimbursement", "incidental_expense"].includes(claim.claimType)
    ) {
      return null;
    }
    return this.snapshot(
      tx,
      row as ExpenseClaimPaymentExecutionRow,
      claim as ExpenseClaimPaymentRow
    );
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "费用实际付款正式来源");
    const affiliate = frozenAffiliateFromJson(source, "费用实际付款");
    const occurredAt = requiredJsonDate(source, "paidAt", "费用实际付款");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "费用实际付款");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "费用实际付款"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "费用实际付款");
    if (amountCents <= 0n) throw new BadRequestException("费用实际付款金额必须大于 0");
    const funding = source.registeredFunding === undefined
      ? null
      : requiredJsonRecord(source.registeredFunding, "费用登记付款");
    const isPublicCash = funding !== null && funding.actualPayerCompanyId === null;
    const payer: OperatingSubjectReference = isPublicCash
      ? { kind: "public_cash", id: "public_cash" }
      : { kind: "participating_company", id: funding
          ? requiredJsonText(funding, "actualPayerCompanyId", "费用登记付款")
          : requiredJsonText(source, "paymentSubjectCompanyEntityId", "费用实际付款") };
    const fundsImpact = isPublicCash ? "public_cash_funds_decrease" : "company_project_funds_decrease";
    const isIncludedInOpening = source.openingTreatment === "included_in_opening";
    const claimType = requiredJsonText(source, "claimType", "费用实际付款");
    const payee = claimPayee(source, claimType, "费用实际付款");
    const impacts: OperatingImpactInput[] = [
      {
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:payable`,
        sourceImpactKey: `payable:${requiredJsonText(source, "expenseClaimId", "费用实际付款")}`,
        impactKind: "payable_decrease",
        amountCents,
        direction: "decrease",
        subjectRole: "payee",
        subject: payee,
        description:
          claimType === "reimbursement"
            ? "实际报销付款清偿员工待补付"
            : "零星费用实际付款清偿下游应付"
      }
    ];
    if (!isIncludedInOpening) {
      impacts.push({
        idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
        sourceImpactKey: fundsImpact,
        impactKind: fundsImpact,
        amountCents,
        direction: "decrease",
        subjectRole: "actual_payer",
        subject: payer,
        description: isPublicCash ? "费用实际付款减少公共现金" : "费用实际付款减少我方公司项目资金"
      });
    }
    const debtorCompanyId =
      source.costBearingCompanyEntityId === null
        ? null
        : typeof source.costBearingCompanyEntityId === "string" &&
            source.costBearingCompanyEntityId.trim()
          ? source.costBearingCompanyEntityId.trim()
          : funding !== null
            ? typeof funding.originalDebtorCompanyId === "string" &&
              funding.originalDebtorCompanyId.trim()
              ? funding.originalDebtorCompanyId.trim()
              : funding.originalDebtorCompanyId === null
                ? null
                : typeof source.companyEntityId === "string" &&
                    source.companyEntityId.trim()
                  ? source.companyEntityId.trim()
                  : null
            : typeof source.companyEntityId === "string" &&
                source.companyEntityId.trim()
              ? source.companyEntityId.trim()
              : !isPublicCash
                ? payer.id
                : null;
    const debtor: OperatingSubjectReference | null = debtorCompanyId
      ? { kind: "participating_company", id: debtorCompanyId }
      : null;
    return {
      entryKind: "original",
      input: formalInput({
        snapshot,
        source,
        affiliate,
        occurredAt,
        confirmedAt,
        effectiveDate,
        amountCents,
        confirmedByUserId: requiredJsonText(source, "recordedByUserId", "费用实际付款"),
        factKind: "downstream_payment",
        direction: "outflow",
        subjects: { ...(debtor ? { debtor } : {}), actualPayer: payer, payee },
        impacts,
        basisSnapshot: sourceJson({
          authority: "expense_claim_payment_execution",
          voucherFileId: requiredJsonText(source, "voucherFileId", "费用实际付款")
        })
      })
    };
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: ExpenseClaimPaymentExecutionRow,
    loadedClaim?: ExpenseClaimPaymentRow
  ): Promise<OperatingSourceSnapshot> {
    const claim =
      loadedClaim ??
      ((await tx.expenseClaim.findUnique({
        where: { id: row.expenseClaimId },
        select: expenseClaimPaymentSelect()
      })) as ExpenseClaimPaymentRow | null);
    if (
      !claim?.projectId ||
      !["reimbursement", "incidental_expense"].includes(claim.claimType)
    ) {
      throw new BadRequestException("费用实际付款缺少对应的项目费用申请");
    }
    const registeredFunding = await observeRegisteredOperationalPaymentSource(tx, {
      sourceType: EXPENSE_CLAIM_PAYMENT_EXECUTION_SOURCE_TYPE,
      executionId: row.id
    });
    if (!registeredFunding && !claim.paymentSubjectCompanyEntityId) {
      throw new BadRequestException("费用实际付款缺少冻结付款主体");
    }
    const batch = row.paymentBatch ?? (row.paymentBatchId && typeof (tx as { expenseClaimPaymentBatch?: { findUnique?: unknown } }).expenseClaimPaymentBatch?.findUnique === "function"
      ? await tx.expenseClaimPaymentBatch.findUnique({
          where: { id: row.paymentBatchId },
          select: { id: true, code: true, voucherFileId: true }
        })
      : null);
    const effectiveVoucherFileId = row.voucherFileId ?? batch?.voucherFileId ?? null;
    if (!effectiveVoucherFileId) {
      throw new BadRequestException("费用实际付款缺少付款凭证文件");
    }
    const [effectiveDate, affiliate] = await Promise.all([
      readOperatingLedgerEffectiveDate(tx, claim.projectId),
      readAffiliateSnapshot(tx, {
        projectId: claim.projectId,
        occurredAt: row.paidAt
      })
    ]);
    return {
      projectId: claim.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: row.id,
      sourceBusinessCode: `${claim.code}/实付/${row.id}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        expenseClaimId: claim.id,
        claimType: claim.claimType,
        ...(registeredFunding
          ? {
              registeredFunding: {
                id: registeredFunding.id,
                actualPayerCompanyId: registeredFunding.actualPayerCompanyId,
                actualPayerName: registeredFunding.actualPayerName,
                originalDebtorCompanyId: registeredFunding.originalDebtorCompanyId
              },
              ...(registeredFunding.openingTreatment === "included_in_opening"
                ? { openingTreatment: "included_in_opening" }
                : {})
            }
          : { paymentSubjectCompanyEntityId: claim.paymentSubjectCompanyEntityId }),
        ...(claim.companyEntityId !== undefined
          ? { companyEntityId: claim.companyEntityId }
          : {}),
        ...(claim.costBearingCompanySpecified
          ? { costBearingCompanyEntityId: claim.costBearingCompanyEntityId ?? null }
          : {}),
        applicantUserId: claim.applicantUserId,
        applicantNameSnapshot: claim.applicantNameSnapshot,
        applicantPhoneSnapshot: claim.applicantPhoneSnapshot,
        payeeNameSnapshot: claim.payeeNameSnapshot,
        amountCents: row.amountCents.toString(),
        paidAt: row.paidAt.toISOString(),
        confirmedAt: row.createdAt.toISOString(),
        paymentMethod: row.paymentMethod,
        voucherFileId: effectiveVoucherFileId,
        ...(row.paymentBatchId
          ? {
              paymentBatchId: row.paymentBatchId,
              ...(batch?.code ? { paymentBatchCode: batch.code } : {})
            }
          : {}),
        recordedByUserId: row.recordedByUserId,
        note: row.note,
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}

export class EmployeeProjectLoanEntryOperatingSourceAdapter
  implements OperatingSourceAdapter
{
  readonly sourceType = EMPLOYEE_PROJECT_LOAN_ENTRY_SOURCE_TYPE;

  async readProjectSnapshots(
    tx: Parameters<OperatingSourceAdapter["readProjectSnapshots"]>[0],
    projectId: string
  ): Promise<readonly OperatingSourceSnapshot[]> {
    const accounts = await tx.employeeProjectLoanAccount.findMany({
      where: { projectId },
      select: {
        id: true,
        projectId: true,
        userId: true,
        borrowerKind: true,
        borrowerKey: true,
        borrowerNameSnapshot: true,
        companyEntityId: true
      }
    });
    if (!accounts.length) return [];
    const accountById = new Map(
      accounts.map((account) => [account.id, account as EmployeeProjectLoanAccountRow])
    );
    const rows = await tx.employeeProjectLoanEntry.findMany({
      where: {
        loanAccountId: { in: accounts.map((account) => account.id) },
        entryType: { in: [...LOAN_ENTRY_TYPES] },
        sourceOfflineBackfillId: null
      },
      orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
    });
    const rowsByAccountId = new Map<string, EmployeeProjectLoanEntryRow[]>();
    for (const raw of rows) {
      const entryRow = raw as EmployeeProjectLoanEntryRow;
      if (entryRow.sourceOfflineBackfillId) continue;
      const list = rowsByAccountId.get(entryRow.loanAccountId) ?? [];
      list.push(entryRow);
      rowsByAccountId.set(entryRow.loanAccountId, list);
    }
    const operatingCompanyByEntryId = new Map<string, string | null>();
    for (const [accountId, accountRows] of rowsByAccountId) {
      const account = accountById.get(accountId);
      if (!account) throw new BadRequestException("员工借款分录缺少借款账户");
      const analysis = await analyzeEmployeeLoanAccountOperatingState(
        tx,
        account,
        accountRows
      );
      for (const [entryId, companyId] of analysis.operatingCompanyByEntryId) {
        operatingCompanyByEntryId.set(entryId, companyId);
      }
    }
    const snapshots = await Promise.all(
      rows.map(async (row) => {
        const entryRow = row as EmployeeProjectLoanEntryRow;
        if (entryRow.sourceOfflineBackfillId) return null;
        const account = accountById.get(entryRow.loanAccountId);
        if (!account) throw new BadRequestException("员工借款分录缺少借款账户");
        const companyId = operatingCompanyByEntryId.get(entryRow.id) ?? null;
        if (!companyId) return null;
        return this.snapshot(tx, entryRow, account, companyId);
      })
    );
    return snapshots.filter((item): item is OperatingSourceSnapshot => item !== null);
  }

  async readSourceSnapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    locator: OperatingSourceLocator
  ): Promise<OperatingSourceSnapshot | null> {
    const row = await tx.employeeProjectLoanEntry.findUnique({
      where: { id: locator.sourceBusinessId }
    });
    if (
      !row ||
      (row as EmployeeProjectLoanEntryRow).sourceOfflineBackfillId ||
      !LOAN_ENTRY_TYPES.includes(row.entryType as (typeof LOAN_ENTRY_TYPES)[number])
    ) {
      return null;
    }
    const account = await tx.employeeProjectLoanAccount.findUnique({
      where: { id: row.loanAccountId },
      select: {
        id: true,
        projectId: true,
        userId: true,
        borrowerKind: true,
        borrowerKey: true,
        borrowerNameSnapshot: true,
        companyEntityId: true
      }
    });
    if (!account || account.projectId !== locator.projectId) return null;
    const companyId = await this.resolveOperatingCompanyId(
      tx,
      row as EmployeeProjectLoanEntryRow,
      account as EmployeeProjectLoanAccountRow
    );
    if (!companyId) return null;
    return this.snapshot(
      tx,
      row as EmployeeProjectLoanEntryRow,
      account as EmployeeProjectLoanAccountRow,
      companyId
    );
  }

  private async resolveOperatingCompanyId(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: EmployeeProjectLoanEntryRow,
    account: EmployeeProjectLoanAccountRow
  ): Promise<string | null> {
    if (!account.projectId) return null;
    if (row.fundingChannel === "public_cash") return null;
    if (typeof tx.employeeProjectLoanEntry?.findMany === "function") {
      const accountEntries = await tx.employeeProjectLoanEntry.findMany({
        where: {
          loanAccountId: account.id,
          entryType: { in: [...LOAN_ENTRY_TYPES] }
        },
        orderBy: [{ occurredAt: "asc" }, { id: "asc" }]
      });
      if (accountEntries.some((item) => item.id === row.id)) {
        const analysis = await analyzeEmployeeLoanAccountOperatingState(
          tx,
          account,
          accountEntries as EmployeeProjectLoanEntryRow[]
        );
        return analysis.operatingCompanyByEntryId.get(row.id) ?? null;
      }
    }
    // Lightweight unit-test fallback when employeeProjectLoanEntry.findMany is not mocked
    if (row.fundAccountId) {
      const fundAccount = await tx.registeredFundAccount.findUnique({
        where: { id: row.fundAccountId },
        select: { kind: true, companyEntityId: true }
      });
      if (!fundAccount || fundAccount.kind !== "company" || !fundAccount.companyEntityId) return null;
      const participating = await isActiveProjectParticipatingCompanyAt(
        tx as never,
        account.projectId,
        fundAccount.companyEntityId,
        row.occurredAt
      );
      return participating ? fundAccount.companyEntityId : null;
    }
    if (row.entryType === "offset" && row.sourceReservationId) {
      const reservation = await tx.expenseLoanOffsetReservation.findUnique({
        where: { id: row.sourceReservationId },
        select: { loanEntryId: true }
      });
      if (reservation?.loanEntryId) {
        const sourceEntry = await tx.employeeProjectLoanEntry.findUnique({
          where: { id: reservation.loanEntryId },
          select: { fundingChannel: true, fundAccountId: true, occurredAt: true, sourceOfflineBackfillId: true }
        });
        if (!sourceEntry || sourceEntry.sourceOfflineBackfillId || sourceEntry.fundingChannel === "public_cash") {
          return null;
        }
        let sourceCompanyId: string | null = account.companyEntityId ?? null;
        if (sourceEntry.fundAccountId) {
          const fundAccount = await tx.registeredFundAccount.findUnique({
            where: { id: sourceEntry.fundAccountId },
            select: { kind: true, companyEntityId: true }
          });
          sourceCompanyId = fundAccount?.kind === "company" ? fundAccount.companyEntityId : null;
        }
        if (!sourceCompanyId) return null;
        const [sourceActive, offsetActive] = await Promise.all([
          isActiveProjectParticipatingCompanyAt(
            tx as never,
            account.projectId,
            sourceCompanyId,
            sourceEntry.occurredAt ?? row.occurredAt
          ),
          isActiveProjectParticipatingCompanyAt(
            tx as never,
            account.projectId,
            sourceCompanyId,
            row.occurredAt
          )
        ]);
        return sourceActive && offsetActive ? sourceCompanyId : null;
      }
    }
    if (!account.companyEntityId) return null;
    const participating = await isActiveProjectParticipatingCompanyAt(
      tx as never,
      account.projectId,
      account.companyEntityId,
      row.occurredAt
    );
    return participating ? account.companyEntityId : null;
  }

  toOperatingFactInput(
    snapshot: OperatingSourceSnapshot
  ): OperatingSourceFactInput {
    const source = requiredJsonRecord(snapshot.sourceSnapshot, "员工借款分录正式来源");
    const affiliate = frozenAffiliateFromJson(source, "员工借款分录");
    const occurredAt = requiredJsonDate(source, "occurredAt", "员工借款分录");
    const confirmedAt = requiredJsonDate(source, "confirmedAt", "员工借款分录");
    const effectiveDate = requiredJsonDate(
      source,
      "operatingLedgerEffectiveDate",
      "员工借款分录"
    );
    const amountCents = requiredJsonMoney(source, "amountCents", "员工借款分录");
    if (amountCents <= 0n) throw new BadRequestException("员工借款分录金额必须大于 0");
    const employee: OperatingSubjectReference = {
      kind: "employee",
      id: requiredJsonText(source, "employeeUserId", "员工借款分录")
    };
    const company: OperatingSubjectReference = {
      kind: "participating_company",
      id: requiredJsonText(source, "companyEntityId", "员工借款分录")
    };
    const entryType = requiredJsonText(source, "entryType", "员工借款分录");
    const base = {
      snapshot,
      source,
      affiliate,
      occurredAt,
      confirmedAt,
      effectiveDate,
      amountCents,
      confirmedByUserId: requiredJsonText(source, "confirmedByUserId", "员工借款分录"),
      factKind: "employee_loan" as const,
      subjects: { debtor: employee, creditor: company },
      basisSnapshot: sourceJson({ authority: "employee_project_loan_entry", entryType })
    };
    if (entryType === "disbursement") {
      assertLoanDelta(source, amountCents, "借款发放");
      const isIncludedInOpening = source.openingTreatment === "included_in_opening";
      const isOfflineBackfill =
        typeof source.sourceOfflineBackfillId === "string" &&
        source.sourceOfflineBackfillId.trim().length > 0;
      const skipFundsDecrease = isIncludedInOpening || isOfflineBackfill;
      return {
        entryKind: "original",
        input: formalInput({
          ...base,
          direction: "outflow",
          subjects: { ...base.subjects, actualPayer: company, payee: employee },
          impacts: [
            receivableImpact(snapshot, company, amountCents, "increase"),
            ...(!skipFundsDecrease
              ? [companyFundsImpact(snapshot, company, amountCents, "decrease")]
              : [])
          ]
        })
      };
    }
    if (entryType === "offset") {
      assertLoanDelta(source, -amountCents, "借款冲账");
      return {
        entryKind: "original",
        input: formalInput({
          ...base,
          direction: "neutral",
          impacts: [receivableImpact(snapshot, company, amountCents, "decrease")]
        })
      };
    }
    if (entryType === "repayment") {
      assertLoanDelta(source, -amountCents, "借款还款");
      return {
        entryKind: "original",
        input: formalInput({
          ...base,
          direction: "inflow",
          subjects: { ...base.subjects, actualPayer: employee, payee: company },
          impacts: [
            receivableImpact(snapshot, company, amountCents, "decrease"),
            companyFundsImpact(snapshot, company, amountCents, "increase")
          ]
        })
      };
    }
    if (entryType === "reversal") {
      assertLoanDelta(source, amountCents, "借款还款冲销");
      return {
        entryKind: "reversal",
        input: formalInput({
          ...base,
          direction: "outflow",
          subjects: { ...base.subjects, actualPayer: employee, payee: company },
          impacts: [
            {
              ...receivableImpact(snapshot, company, amountCents, "increase"),
              impactKind: "receivable_decrease",
              description: "员工借款还款冲销恢复公司对员工应收"
            },
            {
              ...companyFundsImpact(snapshot, company, amountCents, "decrease"),
              impactKind: "company_project_funds_increase",
              subjectRole: "payee",
              description: "员工借款还款冲销冲减我方公司项目资金回收"
            }
          ],
          adjustsFactId: requiredJsonText(source, "adjustsFactId", "借款还款冲销")
        })
      };
    }
    throw new BadRequestException("该员工借款分录类型不支持计入经营账");
  }

  private async snapshot(
    tx: Parameters<OperatingSourceAdapter["readSourceSnapshot"]>[0],
    row: EmployeeProjectLoanEntryRow,
    account: EmployeeProjectLoanAccountRow,
    operatingCompanyEntityId: string
  ): Promise<OperatingSourceSnapshot> {
    if (!account.projectId) throw new BadRequestException("员工借款账户未关联项目");
    const [
      claim,
      repayment,
      effectiveDate,
      affiliate,
      adjustment,
      reversedRepaymentEntry
    ] = await Promise.all([
      row.sourceExpenseClaimId
        ? tx.expenseClaim.findUnique({
            where: { id: row.sourceExpenseClaimId },
            select: { id: true, code: true, projectId: true, applicantUserId: true, applicantNameSnapshot: true }
          })
        : Promise.resolve(null),
      row.sourceRepaymentId
        ? tx.employeeLoanRepayment.findUnique({
            where: { id: row.sourceRepaymentId },
            select: {
              id: true,
              loanAccountId: true,
              confirmedByUserId: true,
              confirmedAt: true
            }
          })
        : Promise.resolve(null),
      readOperatingLedgerEffectiveDate(tx, account.projectId),
      readAffiliateSnapshot(tx, {
        projectId: account.projectId,
        occurredAt: row.occurredAt
      }),
      row.reversalOfEntryId
        ? tx.operatingFact.findUnique({
            where: {
              sourceType_sourceBusinessId: {
                sourceType: this.sourceType,
                sourceBusinessId: row.reversalOfEntryId
              }
            },
            select: { id: true }
          })
        : Promise.resolve(null)
      ,
      row.reversalOfEntryId
        ? tx.employeeProjectLoanEntry.findUnique({
            where: { id: row.reversalOfEntryId },
            select: {
              id: true,
              loanAccountId: true,
              entryType: true,
              sourceRepaymentId: true,
              amountCents: true,
              balanceDeltaCents: true
            }
          })
        : Promise.resolve(null)
    ]);
    const accountBorrowerKey =
      account.borrowerKey ??
      tryBuildEmployeeLoanBorrowerKey({
        userId: account.userId,
        externalName: account.borrowerNameSnapshot
      })?.borrowerKey ??
      null;
    const claimBorrowerKey = claim
      ? tryBuildEmployeeLoanBorrowerKey({
          userId: claim.applicantUserId,
          externalName: claim.applicantNameSnapshot
        })?.borrowerKey ?? null
      : null;
    if (
      claim &&
      (claim.projectId !== account.projectId ||
        !accountBorrowerKey ||
        claimBorrowerKey !== accountBorrowerKey)
    ) {
      throw new BadRequestException("员工借款分录与费用申请的项目或员工不一致");
    }
    if (repayment && repayment.loanAccountId !== account.id) {
      throw new BadRequestException("员工借款还款分录与借款账户不一致");
    }
    if (row.entryType === "repayment" && (!repayment?.confirmedByUserId || !repayment.confirmedAt)) {
      throw new BadRequestException("员工借款还款缺少冻结确认信息");
    }
    if (
      row.entryType === "reversal" &&
      (!adjustment ||
        !reversedRepaymentEntry ||
        reversedRepaymentEntry.loanAccountId !== account.id ||
        reversedRepaymentEntry.entryType !== "repayment" ||
        !reversedRepaymentEntry.sourceRepaymentId ||
        reversedRepaymentEntry.amountCents !== row.amountCents ||
        reversedRepaymentEntry.balanceDeltaCents !== -row.amountCents)
    ) {
      throw new BadRequestException("员工借款还款冲销缺少完整的原还款经营事实");
    }
    const confirmedByUserId =
      row.entryType === "repayment"
        ? repayment!.confirmedByUserId!
        : row.createdByUserId;
    const confirmedAt =
      row.entryType === "repayment" ? repayment!.confirmedAt! : row.createdAt;
    const employeeIdentifier = account.userId ?? accountBorrowerKey;
    if (!employeeIdentifier) {
      throw new BadRequestException("员工借款账户缺少有效的借款人标识");
    }
    return {
      projectId: account.projectId,
      sourceType: this.sourceType,
      sourceBusinessId: row.id,
      sourceBusinessCode: claim?.code
        ? `${claim.code}/借款分录/${row.id}`
        : `员工借款账户/${account.id}/${row.id}`,
      sourceVersion: 1,
      status: "confirmed",
      sourceSnapshot: sourceJson({
        formalStatus: "confirmed",
        loanAccountId: account.id,
        employeeUserId: employeeIdentifier,
        companyEntityId: operatingCompanyEntityId,
        entryType: row.entryType,
        amountCents: row.amountCents.toString(),
        balanceDeltaCents: row.balanceDeltaCents.toString(),
        sourceExpenseClaimId: row.sourceExpenseClaimId,
        sourceExpenseClaimCode: claim?.code ?? null,
        sourceRepaymentId:
          row.sourceRepaymentId ?? reversedRepaymentEntry?.sourceRepaymentId ?? null,
        reversalOfEntryId: row.reversalOfEntryId,
        ...(adjustment ? { adjustsFactId: adjustment.id } : {}),
        voucherFileId: row.voucherFileId,
        paymentMethod: row.paymentMethod,
        ...(row.openingTreatment === "included_in_opening"
          ? { openingTreatment: "included_in_opening" }
          : {}),
        note: row.note,
        occurredAt: row.occurredAt.toISOString(),
        confirmedByUserId,
        confirmedAt: confirmedAt.toISOString(),
        operatingLedgerEffectiveDate: effectiveDate.toISOString(),
        affiliate
      })
    };
  }
}

type ExpenseClaimPaymentRow = {
  id: string;
  code: string;
  claimType: string;
  projectId: string | null;
  companyEntityId?: string | null;
  costBearingCompanySpecified?: boolean;
  costBearingCompanyEntityId?: string | null;
  applicantUserId: string | null;
  applicantNameSnapshot: string;
  applicantPhoneSnapshot: string | null;
  payeeNameSnapshot: string | null;
  paymentSubjectCompanyEntityId: string | null;
};

function expenseClaimApprovalSelect() {
  return {
    id: true,
    code: true,
    claimType: true,
    incidentalExpenseCategory: true,
    actualPurchaseBatchId: true,
    projectId: true,
    companyEntityId: true,
    costBearingCompanySpecified: true,
    costBearingCompanyEntityId: true,
    applicantUserId: true,
    applicantNameSnapshot: true,
    applicantPhoneSnapshot: true,
    payeeNameSnapshot: true,
    requestedAmountCents: true,
    requestedAmountYuan: true,
    companyPayableAmountCents: true,
    voidedRemainingAmountCents: true,
    closedShortAt: true,
    closedShortByUserId: true,
    closedShortReason: true,
    approvedAt: true,
    status: true
  } as const;
}

function expenseClaimPaymentSelect() {
  return {
    id: true,
    code: true,
    claimType: true,
    projectId: true,
    companyEntityId: true,
    costBearingCompanySpecified: true,
    costBearingCompanyEntityId: true,
    applicantUserId: true,
    applicantNameSnapshot: true,
    applicantPhoneSnapshot: true,
    payeeNameSnapshot: true,
    paymentSubjectCompanyEntityId: true
  } as const;
}

function formalInput(input: {
  snapshot: OperatingSourceSnapshot;
  source: Record<string, Prisma.InputJsonValue>;
  affiliate: ReturnType<typeof frozenAffiliateFromJson>;
  occurredAt: Date;
  confirmedAt: Date;
  effectiveDate: Date;
  amountCents: bigint;
  exactAmountYuan?: string | null;
  confirmedByUserId: string;
  factKind: AppendOperatingFactInput["factKind"];
  direction: AppendOperatingFactInput["direction"];
  subjects: AppendOperatingFactInput["subjects"];
  impacts: AppendOperatingFactInput["impacts"];
  basisSnapshot: Prisma.InputJsonObject;
  adjustsFactId?: string;
}): AppendOperatingFactInput {
  return {
    projectId: input.snapshot.projectId,
    sourceType: input.snapshot.sourceType,
    sourceBusinessId: input.snapshot.sourceBusinessId,
    sourceBusinessCode: input.snapshot.sourceBusinessCode,
    sourceVersion: input.snapshot.sourceVersion,
    idempotencyKey: `${input.snapshot.sourceType}:${input.snapshot.sourceBusinessId}`,
    occurredAt: input.occurredAt,
    confirmedAt: input.confirmedAt,
    confirmedByUserId: input.confirmedByUserId,
    factKind: input.factKind,
    operatingLevel: "project",
    evidenceLevel: "A",
    ...expenseOperatingMoney(input.amountCents, input.exactAmountYuan ?? null),
    currencyCode: "CNY",
    direction: input.direction,
    isBeforeOperatingLedgerEffectiveDate: occurredBeforeEffectiveDate(
      input.occurredAt,
      input.effectiveDate
    ),
    affiliateAssignmentId: input.affiliate.assignmentId,
    affiliateBusinessPartyVersionId: input.affiliate.businessPartyVersionId,
    affiliateNameSnapshot: input.affiliate.name,
    ...(input.affiliate.creditCode
      ? { affiliateCreditCodeSnapshot: input.affiliate.creditCode }
      : {}),
    sourceSnapshot: input.snapshot.sourceSnapshot,
    basisSnapshot: input.basisSnapshot,
    subjects: input.subjects,
    impacts: input.impacts,
    ...(input.adjustsFactId ? { adjustsFactId: input.adjustsFactId } : {})
  };
}

function claimPayee(
  source: Record<string, Prisma.InputJsonValue>,
  claimType: string,
  label: string
): OperatingSubjectReference {
  if (claimType === "reimbursement") {
    const userId = source.applicantUserId;
    if (typeof userId === "string" && userId.trim()) {
      return { kind: "employee", id: userId };
    }
    const name = requiredJsonText(source, "applicantNameSnapshot", label);
    const phone =
      typeof source.applicantPhoneSnapshot === "string"
        ? source.applicantPhoneSnapshot
        : "";
    return {
      kind: "employee",
      id: stableNamedSubjectId("employee", `${name}/${phone}`)
    };
  }
  if (claimType === "incidental_expense") {
    return {
      kind: "downstream_counterparty",
      id: stableNamedSubjectId(
        "downstream_counterparty",
        requiredJsonText(source, "payeeNameSnapshot", label)
      )
    };
  }
  throw new BadRequestException("该费用申请类型不支持计入经营账");
}

function expenseOperatingMoney(amountCents: bigint, exactAmountYuan: string | null): OperatingMoneyInput {
  return exactAmountYuan === null ? { amountCents } : { numericProtocolVersion: 2, amountCents: null, amountYuan: exactAmountYuan };
}

function positiveSourceAmount(value: string): string {
  const amount = normalizeBusinessAmount(value);
  if (!amount || amount === "0.0000") throw new BadRequestException("报销费用金额必须大于 0");
  return amount;
}

function reimbursementCostImpacts(
  snapshot: OperatingSourceSnapshot,
  source: Record<string, Prisma.InputJsonValue>,
  company: OperatingSubjectReference | null,
  requestedAmountCents: bigint,
  requestedAmountYuan: string | null
): AppendOperatingFactInput["impacts"] {
  const lines = source.reimbursementLines;
  if (!Array.isArray(lines) || !lines.length) throw new BadRequestException("报销确认快照缺少费用明细");

  let totalCents = 0n;
  const exactLines: string[] = [];
  const impacts: OperatingImpactInput[] = lines.map((entry) => {
    const line = requiredJsonRecord(entry, "报销费用明细");
    const amountCents = requiredJsonMoney(line, "amountCents", "报销费用明细");
    const exactAmountYuan = requestedAmountYuan === null
      ? null
      : positiveSourceAmount(requiredJsonText(line, "amountYuan", "报销费用明细"));
    if (amountCents < 0n || (amountCents === 0n && exactAmountYuan === null)) {
      throw new BadRequestException("报销费用明细金额必须大于 0");
    }
    totalCents += amountCents;
    if (exactAmountYuan !== null) exactLines.push(exactAmountYuan);
    const sortOrder = requiredJsonText(line, "sortOrder", "报销费用明细");
    const categoryName = requiredJsonText(line, "expenseCategory", "报销费用明细");
    const costCategoryCode = reimbursementCostCategoryForLine(categoryName);
    return {
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost:${sortOrder}`,
      sourceImpactKey: `confirmed_cost:${sortOrder}`,
      impactKind: "confirmed_cost",
      ...expenseOperatingMoney(amountCents, exactAmountYuan),
      direction: "increase",
      ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
      costCategoryCode,
      description: `报销费用确认：${categoryName}`,
      impactSnapshot: sourceJson({
        lineId: requiredJsonText(line, "id", "报销费用明细"),
        occurredOn: requiredJsonText(line, "occurredOn", "报销费用明细"),
        purpose: requiredJsonText(line, "purpose", "报销费用明细")
      })
    };
  });
  if (totalCents !== requestedAmountCents ||
    (requestedAmountYuan !== null && sumBusinessAmounts(exactLines) !== requestedAmountYuan)) {
    throw new BadRequestException("报销费用明细合计与确认金额不一致");
  }
  return impacts;
}

function incidentalCostImpacts(
  snapshot: OperatingSourceSnapshot,
  source: Record<string, Prisma.InputJsonValue>,
  company: OperatingSubjectReference | null,
  amountCents: bigint
): AppendOperatingFactInput["impacts"] {
  const category = requiredJsonText(source, "incidentalExpenseCategory", "零星费用确认");
  const costCategoryCode = resolveIncidentalExpenseCostCategoryCode(category, {
    strict: true
  });
  return [
    {
      idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:confirmed_cost`,
      sourceImpactKey: "confirmed_cost",
      impactKind: "confirmed_cost",
      amountCents,
      direction: "increase",
      ...(company ? { subjectRole: "cost_bearing_company" as const, subject: company } : {}),
      costCategoryCode,
      description: "零星费用确认项目成本"
    }
  ];
}

function isVoidRemainingBusinessId(sourceBusinessId: string): boolean {
  return (
    sourceBusinessId.endsWith(":void_remaining") ||
    sourceBusinessId.includes(":void_remaining:")
  );
}

function extractClaimIdFromCorrectionBusinessId(
  sourceBusinessId: string
): string | null {
  if (sourceBusinessId.endsWith(":void_remaining")) {
    return sourceBusinessId.slice(0, -":void_remaining".length) || null;
  }
  const voidIndex = sourceBusinessId.indexOf(":void_remaining:");
  if (voidIndex > 0) {
    return sourceBusinessId.slice(0, voidIndex);
  }
  const corrIndex = sourceBusinessId.indexOf(":correction:");
  if (corrIndex > 0) {
    return sourceBusinessId.slice(0, corrIndex);
  }
  return null;
}

function receivableImpact(
  snapshot: OperatingSourceSnapshot,
  company: OperatingSubjectReference,
  amountCents: bigint,
  direction: "increase" | "decrease"
): AppendOperatingFactInput["impacts"][number] {
  return {
    idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:receivable`,
    sourceImpactKey: "receivable",
    impactKind: direction === "increase" ? "receivable_increase" : "receivable_decrease",
    amountCents,
    direction,
    subjectRole: "creditor",
    subject: company,
    description: direction === "increase" ? "员工借款增加公司对员工应收" : "员工借款清偿减少公司对员工应收"
  };
}

function companyFundsImpact(
  snapshot: OperatingSourceSnapshot,
  company: OperatingSubjectReference,
  amountCents: bigint,
  direction: "increase" | "decrease"
): AppendOperatingFactInput["impacts"][number] {
  return {
    idempotencyKey: `${snapshot.sourceType}:${snapshot.sourceBusinessId}:funds`,
    sourceImpactKey: "funds",
    impactKind:
      direction === "increase"
        ? "company_project_funds_increase"
        : "company_project_funds_decrease",
    amountCents,
    direction,
    subjectRole: direction === "increase" ? "payee" : "actual_payer",
    subject: company,
    description: direction === "increase" ? "员工还款增加我方公司项目资金" : "员工借款或冲销减少我方公司项目资金"
  };
}

function assertLoanDelta(
  source: Record<string, Prisma.InputJsonValue>,
  expected: bigint,
  label: string
) {
  if (requiredJsonMoney(source, "balanceDeltaCents", label) !== expected) {
    throw new BadRequestException(`${label}余额变动与金额不一致`);
  }
}
