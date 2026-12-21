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

export interface ProjectOverviewIntegrityOptions {
  paymentRequestRows?: ReadonlyArray<{ paidAmountCents: bigint; createdAt?: Date | string }>;
  companyEntityIds?: ReadonlyArray<string>;
  asOf?: Date | string;
  filterCompanyEntityId?: string;
  filterCompanyEntityIds?: ReadonlyArray<string>;
}

interface OptionalIntegrityClient {
  settlement?: {
    findMany?: (args: {
      where: {
        projectId: string;
        status: { in: string[] };
        amountCents?: { gt: bigint };
        createdAt?: { lte: Date };
      };
      select: { id: true; amountCents: true; createdAt?: true };
      take?: number;
    }) => Promise<Array<{ id: string; amountCents: bigint; createdAt?: Date | string }>>;
  };
  paymentRequest?: {
    findMany?: (args: {
      where: {
        projectId: string;
        paidAmountCents: { gt: bigint };
        createdAt?: { lte: Date };
      };
      select: { id: true; paidAmountCents: true; createdAt?: true };
      take?: number;
    }) => Promise<Array<{ id: string; paidAmountCents: bigint; createdAt?: Date | string }>>;
  };
  projectParticipatingCompany?: {
    findMany?: (args: {
      where: {
        projectId: string;
        endedAt?: null;
        effectiveFrom?: { lte: Date };
        OR?: Array<{ endedAt: null } | { endedAt: { gt: Date } }>;
      };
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
      where: { accountId: { in: string[] }; status: string; asOfDate?: { lte: string } };
      select: { accountId: true; asOfDate?: true };
    }) => Promise<Array<{ accountId: string; asOfDate?: string }>>;
  };
}

function parseAsOfBounds(asOf: Date | string | undefined): { date: Date; day: string } | null {
  if (!asOf) return null;
  if (asOf instanceof Date) {
    if (Number.isNaN(asOf.getTime())) return null;
    return { date: asOf, day: asOf.toISOString().slice(0, 10) };
  }
  const trimmed = asOf.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T23:59:59.999Z`);
    if (Number.isNaN(parsed.getTime())) return null;
    return { date: parsed, day: trimmed };
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return { date: parsed, day: parsed.toISOString().slice(0, 10) };
}

function isOnOrBeforeAsOf(value: Date | string | undefined, cutoff: Date | null): boolean {
  if (!cutoff || value === undefined) return true;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return true;
  return parsed.getTime() <= cutoff.getTime();
}

function resolveCompanyFilterSet(
  preloaded?: ProjectOverviewIntegrityOptions
): Set<string> | null {
  const values = [
    ...(preloaded?.filterCompanyEntityId ? [preloaded.filterCompanyEntityId] : []),
    ...(preloaded?.filterCompanyEntityIds ?? [])
  ]
    .map((id) => id.trim())
    .filter(Boolean);
  return values.length > 0 ? new Set(values) : null;
}

function isZeroOrEmptyCents(value: string | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  const trimmed = value.trim();
  return trimmed === "" || trimmed === "0";
}

export async function readProjectOverviewIntegritySignals(
  tx: Prisma.TransactionClient | unknown,
  projectId: string,
  preloaded?: ProjectOverviewIntegrityOptions
): Promise<ProjectOverviewIntegritySignals> {
  const client = (tx ?? {}) as OptionalIntegrityClient;
  const asOfBounds = parseAsOfBounds(preloaded?.asOf);
  const companyFilterSet = resolveCompanyFilterSet(preloaded);

  let hasEffectiveSettlementFacts = false;
  if (typeof client.settlement?.findMany === "function") {
    const effectiveSettlements = await client.settlement.findMany({
      where: {
        projectId,
        status: { in: ["effective", "partially_paid", "paid"] },
        amountCents: { gt: 0n },
        ...(asOfBounds ? { createdAt: { lte: asOfBounds.date } } : {})
      },
      select: { id: true, amountCents: true },
      take: 1
    });
    hasEffectiveSettlementFacts = effectiveSettlements.some(
      (row) => row.amountCents > 0n && isOnOrBeforeAsOf(row.createdAt, asOfBounds?.date ?? null)
    );
  }

  let hasPaidPaymentFacts = false;
  if (preloaded?.paymentRequestRows) {
    hasPaidPaymentFacts = preloaded.paymentRequestRows.some(
      (row) => row.paidAmountCents > 0n && isOnOrBeforeAsOf(row.createdAt, asOfBounds?.date ?? null)
    );
  } else if (typeof client.paymentRequest?.findMany === "function") {
    const paidRequests = await client.paymentRequest.findMany({
      where: {
        projectId,
        paidAmountCents: { gt: 0n },
        ...(asOfBounds ? { createdAt: { lte: asOfBounds.date } } : {})
      },
      select: { id: true, paidAmountCents: true },
      take: 1
    });
    hasPaidPaymentFacts = paidRequests.some(
      (row) => row.paidAmountCents > 0n && isOnOrBeforeAsOf(row.createdAt, asOfBounds?.date ?? null)
    );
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
        where: asOfBounds
          ? {
              projectId,
              effectiveFrom: { lte: asOfBounds.date },
              OR: [{ endedAt: null }, { endedAt: { gt: asOfBounds.date } }]
            }
          : { projectId, endedAt: null },
        select: { companyEntityId: true }
      });
      for (const row of participants) {
        if (row.companyEntityId) companyIdSet.add(row.companyEntityId);
      }
    }
    const companyIds = [...companyIdSet]
      .filter((companyId) => !companyFilterSet || companyFilterSet.has(companyId))
      .sort((a, b) => a.localeCompare(b));
    if (companyIds.length > 0) {
      const accounts = await client.registeredFundAccount.findMany({
        where: { companyEntityId: { in: companyIds } },
        select: { id: true, companyEntityId: true }
      });
      const accountsByCompanyId = new Map<string, string[]>();
      const allAccountIds = new Set<string>();
      for (const row of accounts) {
        if (!row.companyEntityId || !row.id) continue;
        allAccountIds.add(row.id);
        const list = accountsByCompanyId.get(row.companyEntityId) ?? [];
        if (!list.includes(row.id)) list.push(row.id);
        accountsByCompanyId.set(row.companyEntityId, list);
      }
      for (const list of accountsByCompanyId.values()) {
        list.sort((a, b) => a.localeCompare(b));
      }
      const accountIds = [...allAccountIds].sort((a, b) => a.localeCompare(b));
      const confirmedRegs = accountIds.length
        ? await client.fundAccountBalanceRegistration.findMany({
            where: {
              accountId: { in: accountIds },
              status: "confirmed",
              ...(asOfBounds ? { asOfDate: { lte: asOfBounds.day } } : {})
            },
            select: { accountId: true }
          })
        : [];
      const confirmedAccountIds = new Set(
        confirmedRegs
          .filter((row) => !asOfBounds || !row.asOfDate || row.asOfDate <= asOfBounds.day)
          .map((row) => row.accountId)
      );
      hasUnverifiedPhysicalOpening = companyIds.some((companyId) => {
        const companyAccountIds = accountsByCompanyId.get(companyId) ?? [];
        return (
          companyAccountIds.length === 0 ||
          companyAccountIds.some((accountId) => !confirmedAccountIds.has(accountId))
        );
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

  const existingNotices = new Set(subject.integrity.notices);
  const notices: string[] = [];
  const pushNotice = (notice: string) => {
    if (!existingNotices.has(notice)) {
      existingNotices.add(notice);
      notices.push(notice);
    }
  };

  const projectedCostZero =
    isZeroOrEmptyCents(subject.operating.confirmedCostCents) &&
    isZeroOrEmptyCents(subject.operating.payableCents);
  if (projectedCostZero && signals.hasEffectiveSettlementFacts) {
    pushNotice(
      "项目存在已生效结算，但经营汇总仍为 ¥0.00，请先核对或同步经营数据后再作决策依据。"
    );
  }

  const projectedOutflowsZero =
    isZeroOrEmptyCents(subject.actualFunds.confirmedProjectOutflowsCents) &&
    isZeroOrEmptyCents(subject.actualFunds.projectExternalPaidCents);
  if (projectedOutflowsZero && signals.hasPaidPaymentFacts) {
    pushNotice(
      "项目存在已登记实付记录，但经营汇总资金流出仍为 ¥0.00，请核对资金台账与经营汇总同步状态。"
    );
  }

  if (signals.hasUnverifiedPhysicalOpening) {
    pushNotice(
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
  preloaded?: ProjectOverviewIntegrityOptions
): Promise<OverviewIntegrityState> {
  if (!subject.integrity.moneyComplete) {
    return subject.integrity;
  }
  const signals = await readProjectOverviewIntegritySignals(tx, projectId, preloaded);
  return applyProjectOverviewIntegritySignals(subject, signals);
}
