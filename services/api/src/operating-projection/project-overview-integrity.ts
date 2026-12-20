import type { Prisma } from "@prisma/client";

export interface OverviewIntegrityState {
  statusLabel: string;
  moneyComplete: boolean;
  notices: string[];
}

export interface ProjectOverviewIntegritySubject {
  integrity: OverviewIntegrityState;
  operating: {
    confirmedCostCents?: string | null;
    payableCents?: string | null;
  };
  actualFunds: {
    confirmedProjectOutflowsCents?: string | null;
    projectExternalPaidCents?: string | null;
  };
}

export interface ProjectOverviewIntegritySignals {
  hasEffectiveSettlementFacts: boolean;
  hasPaidPaymentFacts: boolean;
  hasUnverifiedPhysicalOpening: boolean;
}

interface OptionalIntegrityClient {
  settlement?: {
    findMany?: (args: {
      where: { projectId: string; status: { in: string[] } };
      select: { id: true; amountCents: true };
      take: number;
    }) => Promise<Array<{ id: string; amountCents: bigint }>>;
  };
  paymentRequest?: {
    findMany?: (args: {
      where: { projectId: string; paidAmountCents: { gt: bigint } };
      select: { id: true; paidAmountCents: true };
      take: number;
    }) => Promise<Array<{ id: string; paidAmountCents: bigint }>>;
  };
  projectParticipatingCompany?: {
    findMany?: (args: {
      where: { projectId: string; endedAt: null };
      select: { companyEntityId: true };
    }) => Promise<Array<{ companyEntityId: string }>>;
  };
  registeredFundAccount?: {
    findMany?: (args: {
      where: { companyEntityId: { in: string[] } };
      select: { id: true; companyEntityId: true };
    }) => Promise<Array<{ id: string; companyEntityId: string | null }>>;
  };
  fundAccountBalanceRegistration?: {
    findMany?: (args: {
      where: { accountId: { in: string[] }; status: string };
      select: { accountId: true };
    }) => Promise<Array<{ accountId: string }>>;
  };
}

function isZeroOrEmptyCents(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "0";
}

export async function readProjectOverviewIntegritySignals(
  tx: Prisma.TransactionClient | unknown,
  projectId: string,
  preloaded?: {
    paymentRequestRows?: ReadonlyArray<{ paidAmountCents: bigint }>;
    companyEntityIds?: ReadonlyArray<string>;
  }
): Promise<ProjectOverviewIntegritySignals> {
  const client = (tx ?? {}) as OptionalIntegrityClient;

  let hasEffectiveSettlementFacts = false;
  if (typeof client.settlement?.findMany === "function") {
    const effectiveSettlements = await client.settlement.findMany({
      where: { projectId, status: { in: ["effective", "partially_paid", "paid"] } },
      select: { id: true, amountCents: true },
      take: 20
    });
    hasEffectiveSettlementFacts = effectiveSettlements.some((row) => row.amountCents > 0n);
  }

  let hasPaidPaymentFacts = false;
  if (preloaded?.paymentRequestRows) {
    hasPaidPaymentFacts = preloaded.paymentRequestRows.some((row) => row.paidAmountCents > 0n);
  } else if (typeof client.paymentRequest?.findMany === "function") {
    const paidRequests = await client.paymentRequest.findMany({
      where: { projectId, paidAmountCents: { gt: 0n } },
      select: { id: true, paidAmountCents: true },
      take: 1
    });
    hasPaidPaymentFacts = paidRequests.some((row) => row.paidAmountCents > 0n);
  }

  let hasUnverifiedPhysicalOpening = false;
  if (
    typeof client.registeredFundAccount?.findMany === "function" &&
    typeof client.fundAccountBalanceRegistration?.findMany === "function"
  ) {
    const companyIdSet = new Set<string>(
      (preloaded?.companyEntityIds ?? []).filter((id): id is string => Boolean(id?.trim()))
    );
    if (typeof client.projectParticipatingCompany?.findMany === "function") {
      const participants = await client.projectParticipatingCompany.findMany({
        where: { projectId, endedAt: null },
        select: { companyEntityId: true }
      });
      for (const row of participants) {
        if (row.companyEntityId) companyIdSet.add(row.companyEntityId);
      }
    }
    const companyIds = [...companyIdSet];
    if (companyIds.length > 0) {
      const accounts = await client.registeredFundAccount.findMany({
        where: { companyEntityId: { in: companyIds } },
        select: { id: true, companyEntityId: true }
      });
      const accountByCompanyId = new Map(
        accounts
          .filter((row): row is { id: string; companyEntityId: string } => Boolean(row.companyEntityId))
          .map((row) => [row.companyEntityId, row.id])
      );
      const accountIds = accounts.map((row) => row.id);
      const confirmedRegs = accountIds.length
        ? await client.fundAccountBalanceRegistration.findMany({
            where: { accountId: { in: accountIds }, status: "confirmed" },
            select: { accountId: true }
          })
        : [];
      const confirmedAccountIds = new Set(confirmedRegs.map((row) => row.accountId));
      hasUnverifiedPhysicalOpening = companyIds.some((companyId) => {
        const accountId = accountByCompanyId.get(companyId);
        return !accountId || !confirmedAccountIds.has(accountId);
      });
    }
  }

  return {
    hasEffectiveSettlementFacts,
    hasPaidPaymentFacts,
    hasUnverifiedPhysicalOpening
  };
}

export function applyProjectOverviewIntegritySignals(
  subject: ProjectOverviewIntegritySubject,
  signals: ProjectOverviewIntegritySignals
): OverviewIntegrityState {
  if (!subject.integrity.moneyComplete) {
    return subject.integrity;
  }

  const notices: string[] = [];

  const projectedCostZero =
    isZeroOrEmptyCents(subject.operating.confirmedCostCents) &&
    isZeroOrEmptyCents(subject.operating.payableCents);
  if (projectedCostZero && signals.hasEffectiveSettlementFacts) {
    notices.push(
      "项目存在已生效结算，但经营投影汇总仍为 ¥0.00，请先核对或同步经营投影后再作决策依据。"
    );
  }

  const projectedOutflowsZero =
    isZeroOrEmptyCents(subject.actualFunds.confirmedProjectOutflowsCents) &&
    isZeroOrEmptyCents(subject.actualFunds.projectExternalPaidCents);
  if (projectedOutflowsZero && signals.hasPaidPaymentFacts) {
    notices.push(
      "项目存在已登记实付事实，但经营投影资金流出仍为 ¥0.00，请核对资金台账与经营投影同步状态。"
    );
  }

  if (signals.hasUnverifiedPhysicalOpening) {
    notices.push(
      "项目关联的物理资金账户尚未完成期初余额核验，当前收支与资金汇总待核对。"
    );
  }

  if (!notices.length) {
    return subject.integrity;
  }

  return {
    statusLabel: "部分经营或资金事实待核对/待同步",
    moneyComplete: false,
    notices: [...subject.integrity.notices, ...notices]
  };
}

export async function reconcileProjectOverviewIntegrity(
  tx: Prisma.TransactionClient | unknown,
  projectId: string,
  subject: ProjectOverviewIntegritySubject,
  preloaded?: {
    paymentRequestRows?: ReadonlyArray<{ paidAmountCents: bigint }>;
    companyEntityIds?: ReadonlyArray<string>;
  }
): Promise<OverviewIntegrityState> {
  if (!subject.integrity.moneyComplete) {
    return subject.integrity;
  }
  const signals = await readProjectOverviewIntegritySignals(tx, projectId, preloaded);
  return applyProjectOverviewIntegritySignals(subject, signals);
}
