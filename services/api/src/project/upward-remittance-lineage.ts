import { Prisma } from "@prisma/client";
import { isBridgedChangeSupplementCarrier } from "../contract/contract-supplement-convergence";
import {
  isHistoricalUpwardDraft,
  requireHistoricalUpwardAuthority
} from "../contract-takeover/historical-upward-authority";
import { dbMoneyToBigInt } from "../money/decimal-money";

export type UpwardRemittanceClient = Pick<
  Prisma.TransactionClient,
  "projectAffiliateCompanyContract" | "projectAffiliateSettlementFact"
> &
  Partial<
    Pick<
      Prisma.TransactionClient,
      "contract" | "contractVersion" | "settlement" | "signedContractSettlement"
    >
  >;

export type UpwardRemittanceContractSource =
  | "affiliate_company_contract"
  | "contract";

export type UpwardRemittanceSettlementSource =
  | "affiliate_settlement_fact"
  | "contract_settlement"
  | "signed_contract_settlement";

export interface ResolvedUpwardRemittanceContract {
  id: string;
  source: UpwardRemittanceContractSource;
  contractReference: string;
  contractName: string;
  companyEntityId: string;
  companyEntityNameSnapshot: string;
  affiliateAssignmentId: string;
  affiliateBusinessPartyVersionId: string;
  affiliateNameSnapshot: string;
  sortDate: Date;
}

export interface ResolvedUpwardRemittanceSettlement {
  id: string;
  source: UpwardRemittanceSettlementSource;
  ledgerId: string;
  affiliateCompanyContractId: string;
  periodLabel: string;
  counterpartyName: string;
  effectDirection: "increase" | "decrease";
  amountCents: bigint;
  affiliateAssignmentId: string;
  affiliateBusinessPartyVersionId: string;
  historicalPaidBaseCents: bigint;
  settlementSourceType?: string;
  sortDate: Date;
}

export type LocatedUpwardRemittanceSettlement =
  | {
      source: "affiliate_settlement_fact";
      id: string;
      ledgerId: string;
    }
  | {
      source: "contract_settlement";
      id: string;
      ledgerId: string;
      contractId: string;
    }
  | {
      source: "signed_contract_settlement";
      id: string;
      ledgerId: string;
      contractId: string;
      contractKind: string;
    };

export interface NonAffiliateUpwardSettlementCoverageBase {
  source: "contract_settlement" | "signed_contract_settlement";
  settlementId: string;
  contractId: string;
  effectiveAmountCents: bigint;
  historicalPaidBaseCents: bigint;
}

export interface UpwardSettlementOperatingPayable {
  source: UpwardRemittanceSettlementSource;
  ledgerId: string;
  payableAmountCents: bigint;
}

const VALID_CONTRACT_SETTLEMENT_STATUSES = [
  "effective",
  "partially_paid",
  "paid"
] as const;

const VALID_CONTRACT_SETTLEMENT_STATUS_SET = new Set<string>(
  VALID_CONTRACT_SETTLEMENT_STATUSES
);

const VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS = [
  "downstream",
  "upward"
] as const;

const VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET = new Set<string>(
  VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS
);

const SIGNED_SETTLEMENT_SAVEPOINT = "jg_upward_signed_settlement_v1";

function toDateOrEpoch(value: Date | string | null | undefined): Date {
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value;
  }
  if (typeof value === "string") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return parsed;
    }
  }
  return new Date(0);
}

function nonEmptyTrimmed(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function compareDescByDateThenCreatedAtThenId(
  left: { sortDate: Date; createdAt: Date; id: string },
  right: { sortDate: Date; createdAt: Date; id: string }
): number {
  const diff = right.sortDate.getTime() - left.sortDate.getTime();
  if (diff !== 0) return diff;
  const createdDiff = right.createdAt.getTime() - left.createdAt.getTime();
  if (createdDiff !== 0) return createdDiff;
  return left.id.localeCompare(right.id);
}

function compareDescByDateThenId(
  left: { sortDate: Date; id: string },
  right: { sortDate: Date; id: string }
): number {
  const diff = right.sortDate.getTime() - left.sortDate.getTime();
  if (diff !== 0) return diff;
  return left.id.localeCompare(right.id);
}

function formatContractSettlementPeriodLabel(row: {
  periodLabel: string | null | undefined;
  code: string;
}): string {
  const label = nonEmptyTrimmed(row.periodLabel);
  if (label) return label;
  if (row.code.startsWith("HT-OPEN-")) return "历史期初";
  return row.code;
}

/**
 * 将 SignedContractSettlement.amountYuan (Decimal(24, 4)) 精确换算为整数分，严禁浮点运算。
 * 非正数或格式非法返回 null。
 */
export function signedContractSettlementAmountYuanToCents(
  value:
    | Prisma.Decimal
    | { toString(): string; toFixed?: (dp?: number) => string }
    | string
    | null
    | undefined
): bigint | null {
  if (value === null || value === undefined) return null;
  const raw =
    typeof value === "string"
      ? value.trim()
      : typeof value.toFixed === "function"
        ? value.toFixed(4).trim()
        : value.toString().trim();
  if (!raw) return null;
  const match = /^(-?\d+)(?:\.(\d+))?$/u.exec(raw);
  if (!match) return null;
  const [, rawWhole, rawFrac = ""] = match;
  if (rawWhole.startsWith("-") || rawFrac.length > 4) return null;
  const units = BigInt(rawWhole) * 10000n + BigInt(rawFrac.padEnd(4, "0"));
  if (units <= 0n) return null;
  const cents = units / 100n + (units % 100n >= 50n ? 1n : 0n);
  return cents > 0n ? cents : null;
}

export function isSignedContractSettlementUnavailableError(
  error: unknown
): boolean {
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (error.code === "P2021") return true;
    const sqlState =
      typeof error.meta?.code === "string" ? error.meta.code : undefined;
    if (sqlState === "42501" || sqlState === "42P01") return true;
  }
  if (error && typeof error === "object") {
    const candidate = error as {
      code?: unknown;
      meta?: { code?: unknown };
      message?: unknown;
    };
    const code = candidate.code;
    const metaCode = candidate.meta?.code;
    if (
      code === "42501" ||
      code === "42P01" ||
      code === "P2021" ||
      metaCode === "42501" ||
      metaCode === "42P01"
    ) {
      return true;
    }
    if (
      typeof candidate.message === "string" &&
      (/42501|42P01|permission denied/iu.test(candidate.message))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 顺序执行 SignedContractSettlement 查询（绝不与同事务的其它查询放进同一个 Promise.all），
 * 在事务内使用 SAVEPOINT 隔离，防止 42501/表不可读中止整条事务。
 */
async function runSignedContractSettlementQuery<T>(
  client: UpwardRemittanceClient,
  fallback: T,
  operation: () => Promise<T>
): Promise<T> {
  const rawClient = client as unknown as {
    $transaction?: unknown;
    $executeRawUnsafe?: (query: string) => Promise<unknown>;
  };
  const inTransaction =
    typeof rawClient.$transaction !== "function" &&
    typeof rawClient.$executeRawUnsafe === "function";

  if (inTransaction) {
    await rawClient.$executeRawUnsafe!(`SAVEPOINT ${SIGNED_SETTLEMENT_SAVEPOINT}`);
  }
  try {
    const result = await operation();
    if (inTransaction) {
      await rawClient.$executeRawUnsafe!(
        `RELEASE SAVEPOINT ${SIGNED_SETTLEMENT_SAVEPOINT}`
      );
    }
    return result;
  } catch (error) {
    if (inTransaction) {
      await rawClient.$executeRawUnsafe!(
        `ROLLBACK TO SAVEPOINT ${SIGNED_SETTLEMENT_SAVEPOINT}`
      );
      await rawClient.$executeRawUnsafe!(
        `RELEASE SAVEPOINT ${SIGNED_SETTLEMENT_SAVEPOINT}`
      );
    }
    if (isSignedContractSettlementUnavailableError(error)) {
      return fallback;
    }
    throw error;
  }
}

type ContractRowLike = {
  id: string;
  code: string | null;
  temporaryCode?: string | null;
  name: string;
  counterparty?: string | null;
  contractTypeKey?: string | null;
  voidedAt?: Date | null;
  createdAt?: Date | null;
  updatedAt?: Date | null;
};

type ContractVersionRowLike = {
  id: string;
  contractId: string;
  versionNo?: number;
  status: string;
  effectiveAt?: Date | null;
  signingSubjectType: string | null;
  companyEntityIdSnapshot?: string | null;
  companyEntityNameSnapshot?: string | null;
  affiliateAssignmentId?: string | null;
  affiliateBusinessPartyVersionId?: string | null;
  affiliateNameSnapshot?: string | null;
  draftData: Prisma.JsonValue;
};

function resolveContractUpwardIdentity(
  contract: ContractRowLike,
  version: ContractVersionRowLike
): ResolvedUpwardRemittanceContract | null {
  if (contract.voidedAt) return null;
  if (version.status !== "effective") return null;
  if (isBridgedChangeSupplementCarrier(contract, version)) return null;

  const contractReference =
    nonEmptyTrimmed(contract.code) ??
    nonEmptyTrimmed(contract.temporaryCode) ??
    contract.name;
  const sortDate = toDateOrEpoch(
    version.effectiveAt ?? contract.updatedAt ?? contract.createdAt
  );

  if (isHistoricalUpwardDraft(version.draftData)) {
    try {
      const authority = requireHistoricalUpwardAuthority(version.draftData);
      return {
        id: contract.id,
        source: "contract",
        contractReference,
        contractName: contract.name,
        companyEntityId: authority.companyEntityId,
        companyEntityNameSnapshot: authority.companyName,
        affiliateAssignmentId: authority.affiliate.assignmentId,
        affiliateBusinessPartyVersionId:
          authority.affiliate.businessPartyVersionId,
        affiliateNameSnapshot: authority.affiliate.name,
        sortDate
      };
    } catch {
      return null;
    }
  }

  if (version.signingSubjectType === "upward") {
    const companyEntityId = nonEmptyTrimmed(version.companyEntityIdSnapshot);
    const companyEntityNameSnapshot = nonEmptyTrimmed(
      version.companyEntityNameSnapshot
    );
    const affiliateAssignmentId = nonEmptyTrimmed(version.affiliateAssignmentId);
    const affiliateBusinessPartyVersionId = nonEmptyTrimmed(
      version.affiliateBusinessPartyVersionId
    );
    const affiliateNameSnapshot = nonEmptyTrimmed(version.affiliateNameSnapshot);
    if (
      !companyEntityId ||
      !companyEntityNameSnapshot ||
      !affiliateAssignmentId ||
      !affiliateBusinessPartyVersionId ||
      !affiliateNameSnapshot
    ) {
      return null;
    }
    return {
      id: contract.id,
      source: "contract",
      contractReference,
      contractName: contract.name,
      companyEntityId,
      companyEntityNameSnapshot,
      affiliateAssignmentId,
      affiliateBusinessPartyVersionId,
      affiliateNameSnapshot,
      sortDate
    };
  }

  return null;
}

export async function listUpwardRemittanceContracts(
  client: UpwardRemittanceClient,
  projectId: string
): Promise<ResolvedUpwardRemittanceContract[]> {
  const canReadContracts =
    typeof client.contract?.findMany === "function" &&
    typeof client.contractVersion?.findMany === "function";

  const [affiliateCompanyContracts, contractRows] = await Promise.all([
    client.projectAffiliateCompanyContract.findMany({
      where: { projectId, status: "confirmed" },
      select: {
        id: true,
        contractReference: true,
        contractName: true,
        companyEntityId: true,
        companyEntityNameSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        signedAt: true
      },
      orderBy: [{ signedAt: "desc" }, { id: "asc" }]
    }),
    canReadContracts
      ? client.contract!.findMany({
          where: { projectId, voidedAt: null },
          select: {
            id: true,
            code: true,
            temporaryCode: true,
            name: true,
            counterparty: true,
            contractTypeKey: true,
            voidedAt: true,
            createdAt: true,
            updatedAt: true
          }
        })
      : Promise.resolve([])
  ]);

  const byId = new Map<string, ResolvedUpwardRemittanceContract>();
  for (const row of affiliateCompanyContracts) {
    byId.set(row.id, {
      id: row.id,
      source: "affiliate_company_contract",
      contractReference: row.contractReference,
      contractName: row.contractName,
      companyEntityId: row.companyEntityId,
      companyEntityNameSnapshot: row.companyEntityNameSnapshot,
      affiliateAssignmentId: row.affiliateAssignmentId ?? "",
      affiliateBusinessPartyVersionId: row.affiliateBusinessPartyVersionId ?? "",
      affiliateNameSnapshot: row.affiliateNameSnapshot ?? "",
      sortDate: toDateOrEpoch(row.signedAt)
    });
  }

  if (canReadContracts && contractRows.length > 0) {
    const versionRows = await client.contractVersion!.findMany({
      where: {
        contractId: { in: contractRows.map((row) => row.id) },
        status: "effective"
      },
      orderBy: [{ versionNo: "desc" }, { effectiveAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        contractId: true,
        versionNo: true,
        status: true,
        effectiveAt: true,
        signingSubjectType: true,
        companyEntityIdSnapshot: true,
        companyEntityNameSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        draftData: true
      }
    });

    const latestEffectiveByContractId = new Map<
      string,
      ContractVersionRowLike
    >();
    for (const version of versionRows) {
      if (version.status !== "effective") continue;
      if (!latestEffectiveByContractId.has(version.contractId)) {
        latestEffectiveByContractId.set(version.contractId, version);
      }
    }

    for (const contract of contractRows) {
      if (byId.has(contract.id)) continue;
      const version = latestEffectiveByContractId.get(contract.id);
      if (!version) continue;
      const resolved = resolveContractUpwardIdentity(contract, version);
      if (resolved) {
        byId.set(resolved.id, resolved);
      }
    }
  }

  return [...byId.values()].sort(compareDescByDateThenId);
}

export async function resolveUpwardRemittanceContract(
  client: UpwardRemittanceClient,
  projectId: string,
  contractId: string
): Promise<ResolvedUpwardRemittanceContract | null> {
  const companyContract =
    await client.projectAffiliateCompanyContract.findFirst({
      where: {
        id: contractId,
        projectId,
        status: "confirmed"
      },
      select: {
        id: true,
        contractReference: true,
        contractName: true,
        companyEntityId: true,
        companyEntityNameSnapshot: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true,
        affiliateNameSnapshot: true,
        signedAt: true
      }
    });
  if (companyContract) {
    return {
      id: companyContract.id ?? contractId,
      source: "affiliate_company_contract",
      contractReference: companyContract.contractReference ?? "",
      contractName: companyContract.contractName ?? "",
      companyEntityId: companyContract.companyEntityId,
      companyEntityNameSnapshot: companyContract.companyEntityNameSnapshot,
      affiliateAssignmentId: companyContract.affiliateAssignmentId,
      affiliateBusinessPartyVersionId:
        companyContract.affiliateBusinessPartyVersionId,
      affiliateNameSnapshot: companyContract.affiliateNameSnapshot ?? "",
      sortDate: toDateOrEpoch(companyContract.signedAt)
    };
  }

  if (typeof client.contract?.findFirst !== "function") {
    return null;
  }
  const canReadVersion =
    typeof client.contractVersion?.findMany === "function" ||
    typeof client.contractVersion?.findFirst === "function";
  if (!canReadVersion) {
    return null;
  }

  const contract = await client.contract.findFirst({
    where: { id: contractId, projectId, voidedAt: null },
    select: {
      id: true,
      code: true,
      temporaryCode: true,
      name: true,
      counterparty: true,
      contractTypeKey: true,
      voidedAt: true,
      createdAt: true,
      updatedAt: true
    }
  });
  if (!contract || contract.voidedAt) {
    return null;
  }

  const versionSelect = {
    id: true,
    contractId: true,
    versionNo: true,
    status: true,
    effectiveAt: true,
    signingSubjectType: true,
    companyEntityIdSnapshot: true,
    companyEntityNameSnapshot: true,
    affiliateAssignmentId: true,
    affiliateBusinessPartyVersionId: true,
    affiliateNameSnapshot: true,
    draftData: true
  } as const;

  const version =
    typeof client.contractVersion?.findMany === "function"
      ? (
          await client.contractVersion.findMany({
            where: { contractId: contract.id, status: "effective" },
            orderBy: [
              { versionNo: "desc" },
              { effectiveAt: "desc" },
              { id: "desc" }
            ],
            take: 1,
            select: versionSelect
          })
        )[0] ?? null
      : await client.contractVersion!.findFirst({
          where: { contractId: contract.id, status: "effective" },
          orderBy: [
            { versionNo: "desc" },
            { effectiveAt: "desc" },
            { id: "desc" }
          ],
          select: versionSelect
        });

  if (!version) return null;
  return resolveContractUpwardIdentity(contract, version);
}

export async function listUpwardRemittanceSettlements(
  client: UpwardRemittanceClient,
  projectId: string,
  preloadedContracts?: readonly ResolvedUpwardRemittanceContract[]
): Promise<ResolvedUpwardRemittanceSettlement[]> {
  const contracts =
    preloadedContracts ??
    (await listUpwardRemittanceContracts(client, projectId));
  const contractById = new Map(contracts.map((c) => [c.id, c]));
  const contractModelUpwardIds = contracts
    .filter((c) => c.source === "contract")
    .map((c) => c.id);
  const allUpwardContractIds = contracts.map((c) => c.id);

  const [affiliateSettlements, contractSettlements] = await Promise.all([
    client.projectAffiliateSettlementFact.findMany({
      where: {
        projectId,
        status: "confirmed",
        affiliateCompanyContractId: { not: null }
      },
      select: {
        id: true,
        ledgerId: true,
        affiliateCompanyContractId: true,
        periodLabel: true,
        counterpartyName: true,
        effectDirection: true,
        amountCents: true,
        settledAt: true,
        createdAt: true,
        affiliateAssignmentId: true,
        affiliateBusinessPartyVersionId: true
      },
      orderBy: [{ settledAt: "desc" }, { createdAt: "desc" }, { id: "asc" }]
    }),
    contractModelUpwardIds.length > 0 &&
    typeof client.settlement?.findMany === "function"
      ? client.settlement.findMany({
          where: {
            projectId,
            contractId: { in: contractModelUpwardIds },
            status: { in: [...VALID_CONTRACT_SETTLEMENT_STATUSES] },
            amountCents: { gt: 0n }
          },
          select: {
            id: true,
            contractId: true,
            code: true,
            periodLabel: true,
            status: true,
            amountCents: true,
            paidAmountCents: true,
            sourceType: true,
            periodEnd: true,
            createdAt: true
          },
          orderBy: [{ periodEnd: "desc" }, { createdAt: "desc" }, { id: "asc" }]
        })
      : Promise.resolve([])
  ]);

  // SignedContractSettlement 顺序查询，防止事务内 SAVEPOINT 与并行查询交错
  const signedSettlements =
    allUpwardContractIds.length > 0 &&
    typeof client.signedContractSettlement?.findMany === "function"
      ? await runSignedContractSettlementQuery(client, [], () =>
          client.signedContractSettlement!.findMany({
            where: {
              projectId,
              state: "confirmed",
              contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] },
              contractId: { in: allUpwardContractIds }
            },
            select: {
              id: true,
              contractId: true,
              contractKind: true,
              state: true,
              number: true,
              amountYuan: true,
              reviewedAt: true,
              createdAt: true
            },
            orderBy: [
              { reviewedAt: "desc" },
              { createdAt: "desc" },
              { id: "asc" }
            ]
          })
        )
      : [];

  const result: Array<{
    item: ResolvedUpwardRemittanceSettlement;
    createdAt: Date;
  }> = [];
  const seenIds = new Set<string>();

  for (const row of affiliateSettlements) {
    if (!row.affiliateCompanyContractId) continue;
    seenIds.add(row.id);
    result.push({
      item: {
        id: row.id,
        source: "affiliate_settlement_fact",
        ledgerId: row.ledgerId,
        affiliateCompanyContractId: row.affiliateCompanyContractId,
        periodLabel: row.periodLabel,
        counterpartyName: row.counterpartyName,
        effectDirection:
          row.effectDirection === "decrease" ? "decrease" : "increase",
        amountCents: row.amountCents,
        affiliateAssignmentId: row.affiliateAssignmentId ?? "",
        affiliateBusinessPartyVersionId: row.affiliateBusinessPartyVersionId ?? "",
        historicalPaidBaseCents: 0n,
        sortDate: toDateOrEpoch(row.settledAt)
      },
      createdAt: toDateOrEpoch(row.createdAt)
    });
  }

  for (const row of contractSettlements) {
    if (seenIds.has(row.id)) continue;
    if (
      row.status !== undefined &&
      !VALID_CONTRACT_SETTLEMENT_STATUS_SET.has(row.status)
    ) {
      continue;
    }
    const contract = contractById.get(row.contractId);
    if (!contract || contract.source !== "contract") continue;
    const amountCents = dbMoneyToBigInt(row.amountCents, "合同结算金额");
    if (amountCents <= 0n) continue;
    seenIds.add(row.id);
    result.push({
      item: {
        id: row.id,
        source: "contract_settlement",
        ledgerId: row.id,
        affiliateCompanyContractId: row.contractId,
        periodLabel: formatContractSettlementPeriodLabel(row),
        counterpartyName: contract.companyEntityNameSnapshot,
        effectDirection: "increase",
        amountCents,
        affiliateAssignmentId: contract.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId,
        historicalPaidBaseCents:
          row.sourceType === "historical_takeover"
            ? dbMoneyToBigInt(row.paidAmountCents ?? 0n, "历史期初已付金额")
            : 0n,
        settlementSourceType: row.sourceType,
        sortDate: toDateOrEpoch(row.periodEnd ?? row.createdAt)
      },
      createdAt: toDateOrEpoch(row.createdAt)
    });
  }

  for (const row of signedSettlements) {
    if (seenIds.has(row.id)) continue;
    if (row.state !== undefined && row.state !== "confirmed") continue;
    if (
      row.contractKind !== undefined &&
      !VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET.has(row.contractKind)
    ) {
      continue;
    }
    const contract = contractById.get(row.contractId);
    if (!contract) continue;
    if (row.contractKind === "downstream" && contract.source !== "contract") {
      continue;
    }
    const amountCents = signedContractSettlementAmountYuanToCents(row.amountYuan);
    if (amountCents === null || amountCents <= 0n) continue;
    seenIds.add(row.id);
    result.push({
      item: {
        id: row.id,
        source: "signed_contract_settlement",
        ledgerId: row.id,
        affiliateCompanyContractId: row.contractId,
        periodLabel: nonEmptyTrimmed(row.number) ?? "已签结算",
        counterpartyName: contract.companyEntityNameSnapshot,
        effectDirection: "increase",
        amountCents,
        affiliateAssignmentId: contract.affiliateAssignmentId,
        affiliateBusinessPartyVersionId: contract.affiliateBusinessPartyVersionId,
        historicalPaidBaseCents: 0n,
        sortDate: toDateOrEpoch(row.reviewedAt ?? row.createdAt)
      },
      createdAt: toDateOrEpoch(row.createdAt)
    });
  }

  return result
    .sort((left, right) =>
      compareDescByDateThenCreatedAtThenId(
        {
          sortDate: left.item.sortDate,
          createdAt: left.createdAt,
          id: left.item.id
        },
        {
          sortDate: right.item.sortDate,
          createdAt: right.createdAt,
          id: right.item.id
        }
      )
    )
    .map((entry) => entry.item);
}

export async function listUpwardRemittanceReferences(
  client: UpwardRemittanceClient,
  projectId: string
): Promise<{
  contracts: ResolvedUpwardRemittanceContract[];
  settlements: ResolvedUpwardRemittanceSettlement[];
}> {
  const contracts = await listUpwardRemittanceContracts(client, projectId);
  const settlements = await listUpwardRemittanceSettlements(
    client,
    projectId,
    contracts
  );
  return { contracts, settlements };
}

export async function locateUpwardRemittanceSettlement(
  client: UpwardRemittanceClient,
  projectId: string,
  settlementId: string
): Promise<LocatedUpwardRemittanceSettlement | null> {
  const affiliateSettlement =
    await client.projectAffiliateSettlementFact.findFirst({
      where: {
        id: settlementId,
        projectId,
        status: "confirmed"
      },
      select: { id: true, ledgerId: true }
    });
  if (affiliateSettlement) {
    return {
      source: "affiliate_settlement_fact",
      id: affiliateSettlement.id ?? settlementId,
      ledgerId: affiliateSettlement.ledgerId
    };
  }

  if (typeof client.settlement?.findFirst === "function") {
    const settlement = await client.settlement.findFirst({
      where: {
        id: settlementId,
        projectId,
        status: { in: [...VALID_CONTRACT_SETTLEMENT_STATUSES] }
      },
      select: {
        id: true,
        contractId: true,
        status: true,
        amountCents: true
      }
    });
    if (
      settlement &&
      (settlement.status === undefined ||
        VALID_CONTRACT_SETTLEMENT_STATUS_SET.has(settlement.status)) &&
      dbMoneyToBigInt(settlement.amountCents, "合同结算金额") > 0n
    ) {
      const contract = await resolveUpwardRemittanceContract(
        client,
        projectId,
        settlement.contractId
      );
      if (contract && contract.source === "contract") {
        return {
          source: "contract_settlement",
          id: settlement.id,
          ledgerId: settlement.id,
          contractId: settlement.contractId
        };
      }
    }
  }

  if (typeof client.signedContractSettlement?.findFirst === "function") {
    const signed = await runSignedContractSettlementQuery(client, null, () =>
      client.signedContractSettlement!.findFirst({
        where: {
          id: settlementId,
          projectId,
          state: "confirmed",
          contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] }
        },
        select: {
          id: true,
          contractId: true,
          contractKind: true,
          state: true,
          amountYuan: true
        }
      })
    );
    if (
      signed &&
      (signed.state === undefined || signed.state === "confirmed") &&
      (signed.contractKind === undefined ||
        VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET.has(signed.contractKind)) &&
      signedContractSettlementAmountYuanToCents(signed.amountYuan) !== null
    ) {
      const contract = await resolveUpwardRemittanceContract(
        client,
        projectId,
        signed.contractId
      );
      if (
        contract &&
        (signed.contractKind !== "downstream" || contract.source === "contract")
      ) {
        return {
          source: "signed_contract_settlement",
          id: signed.id,
          ledgerId: signed.id,
          contractId: signed.contractId,
          contractKind: signed.contractKind
        };
      }
    }
  }

  return null;
}

export async function lockUpwardRemittanceSettlement(
  tx: Prisma.TransactionClient,
  projectId: string,
  target: LocatedUpwardRemittanceSettlement,
  lockAffiliateLedger?: (
    tx: Prisma.TransactionClient,
    projectId: string,
    ledgerId: string
  ) => Promise<void>
): Promise<void> {
  if (target.source === "affiliate_settlement_fact") {
    if (lockAffiliateLedger) {
      await lockAffiliateLedger(tx, projectId, target.ledgerId);
      return;
    }
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "ProjectAffiliateSettlementFact"
      WHERE "projectId" = ${projectId}
        AND "ledgerId" = ${target.ledgerId}
        AND "entryKind" = 'original'
      FOR UPDATE
    `);
    return;
  }
  if (target.source === "contract_settlement") {
    await tx.$queryRaw(Prisma.sql`
      SELECT "id"
      FROM "Settlement"
      WHERE "id" = ${target.id}
        AND "projectId" = ${projectId}
      FOR UPDATE
    `);
    return;
  }
  await tx.$queryRaw(Prisma.sql`
    SELECT "id"
    FROM "SignedContractSettlement"
    WHERE "id" = ${target.id}
      AND "projectId" = ${projectId}
    FOR UPDATE
  `);
}

export async function resolveNonAffiliateUpwardSettlementCoverageBase(
  client: UpwardRemittanceClient,
  projectId: string,
  settlementLedgerId: string
): Promise<NonAffiliateUpwardSettlementCoverageBase | null> {
  if (typeof client.settlement?.findFirst === "function") {
    const settlement = await client.settlement.findFirst({
      where: {
        id: settlementLedgerId,
        projectId,
        status: { in: [...VALID_CONTRACT_SETTLEMENT_STATUSES] }
      },
      select: {
        id: true,
        contractId: true,
        status: true,
        amountCents: true,
        paidAmountCents: true,
        sourceType: true
      }
    });
    if (
      settlement &&
      (settlement.status === undefined ||
        VALID_CONTRACT_SETTLEMENT_STATUS_SET.has(settlement.status))
    ) {
      const effectiveAmountCents = dbMoneyToBigInt(
        settlement.amountCents,
        "合同结算金额"
      );
      if (effectiveAmountCents > 0n) {
        return {
          source: "contract_settlement",
          settlementId: settlement.id,
          contractId: settlement.contractId,
          effectiveAmountCents,
          historicalPaidBaseCents:
            settlement.sourceType === "historical_takeover"
              ? dbMoneyToBigInt(
                  settlement.paidAmountCents ?? 0n,
                  "历史期初已付金额"
                )
              : 0n
        };
      }
    }
  }

  if (typeof client.signedContractSettlement?.findFirst === "function") {
    const signed = await runSignedContractSettlementQuery(client, null, () =>
      client.signedContractSettlement!.findFirst({
        where: {
          id: settlementLedgerId,
          projectId,
          state: "confirmed",
          contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] }
        },
        select: {
          id: true,
          contractId: true,
          contractKind: true,
          state: true,
          amountYuan: true
        }
      })
    );
    if (
      signed &&
      (signed.state === undefined || signed.state === "confirmed") &&
      (signed.contractKind === undefined ||
        VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET.has(signed.contractKind))
    ) {
      const effectiveAmountCents = signedContractSettlementAmountYuanToCents(
        signed.amountYuan
      );
      if (effectiveAmountCents !== null && effectiveAmountCents > 0n) {
        return {
          source: "signed_contract_settlement",
          settlementId: signed.id,
          contractId: signed.contractId,
          effectiveAmountCents,
          historicalPaidBaseCents: 0n
        };
      }
    }
  }

  return null;
}

export async function loadNonAffiliateUpwardSettlementEffectiveMap(
  client: UpwardRemittanceClient,
  projectId: string,
  settlementIds: readonly string[]
): Promise<
  Map<
    string,
    {
      ledgerId: string;
      effectiveAmountCents: bigint;
      historicalPaidBaseCents: bigint;
    }
  >
> {
  const uniqueIds = [...new Set(settlementIds.filter(Boolean))];
  const result = new Map<
    string,
    {
      ledgerId: string;
      effectiveAmountCents: bigint;
      historicalPaidBaseCents: bigint;
    }
  >();
  if (uniqueIds.length === 0) return result;

  if (typeof client.settlement?.findMany === "function") {
    const settlements = await client.settlement.findMany({
      where: {
        projectId,
        id: { in: uniqueIds },
        status: { in: [...VALID_CONTRACT_SETTLEMENT_STATUSES] }
      },
      select: {
        id: true,
        status: true,
        amountCents: true,
        paidAmountCents: true,
        sourceType: true
      }
    });
    for (const row of settlements) {
      if (
        row.status !== undefined &&
        !VALID_CONTRACT_SETTLEMENT_STATUS_SET.has(row.status)
      ) {
        continue;
      }
      const effectiveAmountCents = dbMoneyToBigInt(
        row.amountCents,
        "合同结算金额"
      );
      if (effectiveAmountCents <= 0n) continue;
      result.set(row.id, {
        ledgerId: row.id,
        effectiveAmountCents,
        historicalPaidBaseCents:
          row.sourceType === "historical_takeover"
            ? dbMoneyToBigInt(row.paidAmountCents ?? 0n, "历史期初已付金额")
            : 0n
      });
    }
  }

  const remainingIds = uniqueIds.filter((id) => !result.has(id));
  if (
    remainingIds.length > 0 &&
    typeof client.signedContractSettlement?.findMany === "function"
  ) {
    const signedRows = await runSignedContractSettlementQuery(client, [], () =>
      client.signedContractSettlement!.findMany({
        where: {
          projectId,
          id: { in: remainingIds },
          state: "confirmed",
          contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] }
        },
        select: {
          id: true,
          state: true,
          contractKind: true,
          amountYuan: true
        }
      })
    );
    for (const row of signedRows) {
      if (row.state !== undefined && row.state !== "confirmed") continue;
      if (
        row.contractKind !== undefined &&
        !VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET.has(row.contractKind)
      ) {
        continue;
      }
      const effectiveAmountCents = signedContractSettlementAmountYuanToCents(
        row.amountYuan
      );
      if (effectiveAmountCents === null || effectiveAmountCents <= 0n) continue;
      result.set(row.id, {
        ledgerId: row.id,
        effectiveAmountCents,
        historicalPaidBaseCents: 0n
      });
    }
  }

  return result;
}

export async function resolveUpwardRemittanceSettlementForOperatingSnapshot(
  client: UpwardRemittanceClient,
  projectId: string,
  settlementId: string,
  options: {
    frozenPayableAmountCents: bigint | null;
    expectedContractId?: string | null;
  }
): Promise<UpwardSettlementOperatingPayable | null> {
  const affiliateSettlement =
    await client.projectAffiliateSettlementFact.findFirst({
      where: {
        id: settlementId,
        projectId,
        status: "confirmed"
      },
      select: { ledgerId: true }
    });
  if (affiliateSettlement) {
    if (options.frozenPayableAmountCents !== null) {
      return {
        source: "affiliate_settlement_fact",
        ledgerId: affiliateSettlement.ledgerId,
        payableAmountCents: options.frozenPayableAmountCents
      };
    }
    const ledgerFacts = await client.projectAffiliateSettlementFact.findMany({
      where: {
        projectId,
        ledgerId: affiliateSettlement.ledgerId,
        status: "confirmed"
      },
      select: { effectDirection: true, amountCents: true }
    });
    const payableAmountCents = ledgerFacts.reduce(
      (total, fact) =>
        total +
        (fact.effectDirection === "decrease"
          ? -dbMoneyToBigInt(fact.amountCents, "施工企业结算金额")
          : dbMoneyToBigInt(fact.amountCents, "施工企业结算金额")),
      0n
    );
    return {
      source: "affiliate_settlement_fact",
      ledgerId: affiliateSettlement.ledgerId,
      payableAmountCents
    };
  }

  if (typeof client.settlement?.findFirst === "function") {
    const settlement = await client.settlement.findFirst({
      where: {
        id: settlementId,
        projectId,
        status: { in: [...VALID_CONTRACT_SETTLEMENT_STATUSES] }
      },
      select: {
        id: true,
        contractId: true,
        status: true,
        amountCents: true
      }
    });
    if (
      settlement &&
      (settlement.status === undefined ||
        VALID_CONTRACT_SETTLEMENT_STATUS_SET.has(settlement.status)) &&
      (!options.expectedContractId ||
        settlement.contractId === options.expectedContractId)
    ) {
      const contract = await resolveUpwardRemittanceContract(
        client,
        projectId,
        settlement.contractId
      );
      if (contract && contract.source === "contract") {
        const payableAmountCents =
          options.frozenPayableAmountCents ??
          dbMoneyToBigInt(settlement.amountCents, "合同结算金额");
        return {
          source: "contract_settlement",
          ledgerId: settlement.id,
          payableAmountCents
        };
      }
    }
  }

  if (typeof client.signedContractSettlement?.findFirst === "function") {
    const signed = await runSignedContractSettlementQuery(client, null, () =>
      client.signedContractSettlement!.findFirst({
        where: {
          id: settlementId,
          projectId,
          state: "confirmed",
          contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] }
        },
        select: {
          id: true,
          contractId: true,
          contractKind: true,
          state: true,
          amountYuan: true
        }
      })
    );
    if (
      signed &&
      (signed.state === undefined || signed.state === "confirmed") &&
      (signed.contractKind === undefined ||
        VALID_SIGNED_SETTLEMENT_CONTRACT_KIND_SET.has(signed.contractKind)) &&
      (!options.expectedContractId ||
        signed.contractId === options.expectedContractId)
    ) {
      const contract = await resolveUpwardRemittanceContract(
        client,
        projectId,
        signed.contractId
      );
      if (
        contract &&
        (signed.contractKind !== "downstream" || contract.source === "contract")
      ) {
        const computed = signedContractSettlementAmountYuanToCents(
          signed.amountYuan
        );
        const payableAmountCents =
          options.frozenPayableAmountCents ?? computed ?? 0n;
        return {
          source: "signed_contract_settlement",
          ledgerId: signed.id,
          payableAmountCents
        };
      }
    }
  }

  return null;
}

export async function readSignedContractSettlementByIdSafely(
  client: UpwardRemittanceClient,
  projectId: string,
  settlementId: string
): Promise<{
  id: string;
  contractId: string;
  contractKind: string;
  state: string;
  number: string | null;
  amountYuan: Prisma.Decimal | null;
} | null> {
  if (typeof client.signedContractSettlement?.findFirst !== "function") {
    return null;
  }
  return runSignedContractSettlementQuery(client, null, () =>
    client.signedContractSettlement!.findFirst({
      where: {
        id: settlementId,
        projectId,
        state: "confirmed",
        contractKind: { in: [...VALID_SIGNED_SETTLEMENT_CONTRACT_KINDS] }
      },
      select: {
        id: true,
        contractId: true,
        contractKind: true,
        state: true,
        number: true,
        amountYuan: true
      }
    })
  );
}
