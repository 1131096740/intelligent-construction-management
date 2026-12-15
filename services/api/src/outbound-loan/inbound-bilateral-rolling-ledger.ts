import {
  previewPrincipalRepaymentBackfillImpact,
  projectContributorRollingPrincipal,
  type BackfillImpactPreview,
  type ContributorRollingPrincipalLedger,
  type PrincipalContributorKind,
  type RollingPrincipalBackfillInput,
  type RollingPrincipalFormalApplicationInput,
  type RollingPrincipalOriginInput
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import {
  loadAllContributorRollingData,
  type LoadedContributorRollingData
} from "../fund-account/contributor-rolling-ledger";

type Tx = Prisma.TransactionClient;

export interface ConfirmedInboundBilateralOffsetSummary {
  totalConfirmedYuan: string;
  confirmedCount: number;
  totalPendingYuan: string;
  pendingCount: number;
}

export interface LoadedInboundRollingDataWithBilateralOffsets
  extends LoadedContributorRollingData {
  bilateralSummaryByContributorKey: Map<string, ConfirmedInboundBilateralOffsetSummary>;
  bilateralOffsetRows: Array<{
    id: string;
    code: string;
    status: string;
    revision: number;
    counterpartyKey: string;
    counterpartyKind: string;
    counterpartyId: string | null;
    counterpartyNameSnapshot: string;
    amountYuan: string;
    offsetOn: string;
    createdAt: Date;
    confirmedAt: Date | null;
  }>;
}

function emptyBilateralSummary(): ConfirmedInboundBilateralOffsetSummary {
  return {
    totalConfirmedYuan: "0.0000",
    confirmedCount: 0,
    totalPendingYuan: "0.0000",
    pendingCount: 0
  };
}

/**
 * Loads the #783 inbound contributor rolling principal ledger WITH confirmed
 * non-reversed `LoanBilateralOffsetRecord` rows injected into the inbound
 * reduction pool, keeping 100% parity with migration #400's
 * `jg_registered_principal_return_application_check()` and
 * `jg_loan_bilateral_offset_cap_check()`.
 *
 * Formal return applications always retain first priority (`formalOccupiedYuan`),
 * so bilateral offsets can NEVER crowd out existing pending or approved formal
 * principal return applications.
 */
export async function loadInboundRollingDataWithBilateralOffsets(
  tx: Tx,
  options?: {
    filterContributorKey?: string | null;
    excludeBackfillId?: string | null;
    excludeBilateralOffsetId?: string | null;
  }
): Promise<LoadedInboundRollingDataWithBilateralOffsets> {
  const filterKey = options?.filterContributorKey?.trim() || null;
  const excludeBilateralOffsetId = options?.excludeBilateralOffsetId?.trim() || null;

  const [baseData, rawBilateralRows] = await Promise.all([
    loadAllContributorRollingData(tx, {
      filterContributorKey: filterKey,
      excludeBackfillId: options?.excludeBackfillId ?? null
    }),
    typeof tx.loanBilateralOffsetRecord?.findMany === "function"
      ? tx.loanBilateralOffsetRecord.findMany({
          where: {
            status: { in: ["confirmed", "pending_review"] },
            reversedAt: null,
            ...(filterKey ? { counterpartyKey: filterKey } : {}),
            ...(excludeBilateralOffsetId ? { id: { not: excludeBilateralOffsetId } } : {})
          },
          orderBy: [{ offsetOn: "asc" }, { createdAt: "asc" }, { id: "asc" }]
        })
      : Promise.resolve([])
  ]);

  const confirmedBilateralInputsByKey = new Map<string, RollingPrincipalBackfillInput[]>();
  const bilateralSummaryByContributorKey = new Map<string, ConfirmedInboundBilateralOffsetSummary>();
  const bilateralOffsetRows: LoadedInboundRollingDataWithBilateralOffsets["bilateralOffsetRows"] = [];
  const metaByKey = new Map(baseData.contributorMetaByKey);

  for (const row of rawBilateralRows) {
    const key = row.counterpartyKey;
    const amountYuan = row.amountYuan.toFixed(4);
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        contributorKind: row.counterpartyKind as PrincipalContributorKind,
        contributorName: row.counterpartyNameSnapshot,
        contributorId: row.counterpartyId
      });
    }

    const current = bilateralSummaryByContributorKey.get(key) ?? emptyBilateralSummary();
    if (row.status === "confirmed" && !row.reversedAt) {
      current.totalConfirmedYuan = new Prisma.Decimal(current.totalConfirmedYuan)
        .plus(amountYuan)
        .toFixed(4);
      current.confirmedCount += 1;

      const list = confirmedBilateralInputsByKey.get(key) ?? [];
      list.push({
        id: `bilateral_offset:${row.id}`,
        amountYuan,
        status: "confirmed",
        reversedAt: null,
        paidOn: row.offsetOn
      });
      confirmedBilateralInputsByKey.set(key, list);
    } else if (row.status === "pending_review" && !row.reversedAt) {
      current.totalPendingYuan = new Prisma.Decimal(current.totalPendingYuan)
        .plus(amountYuan)
        .toFixed(4);
      current.pendingCount += 1;
    }
    bilateralSummaryByContributorKey.set(key, current);

    bilateralOffsetRows.push({
      id: row.id,
      code: row.code,
      status: row.status,
      revision: row.revision,
      counterpartyKey: row.counterpartyKey,
      counterpartyKind: row.counterpartyKind,
      counterpartyId: row.counterpartyId,
      counterpartyNameSnapshot: row.counterpartyNameSnapshot,
      amountYuan,
      offsetOn: row.offsetOn,
      createdAt: row.createdAt,
      confirmedAt: row.confirmedAt
    });
  }

  const allKeys = new Set<string>([
    ...baseData.rawInputsByContributorKey.keys(),
    ...confirmedBilateralInputsByKey.keys()
  ]);
  if (filterKey) allKeys.add(filterKey);

  const ledgersByContributorKey = new Map<string, ContributorRollingPrincipalLedger>();
  const rawInputsByContributorKey = new Map<
    string,
    {
      origins: RollingPrincipalOriginInput[];
      applications: RollingPrincipalFormalApplicationInput[];
      backfills: RollingPrincipalBackfillInput[];
    }
  >();

  for (const key of allKeys) {
    const baseRaw = baseData.rawInputsByContributorKey.get(key) ?? {
      origins: [],
      applications: [],
      backfills: []
    };
    const bilateralInputs = confirmedBilateralInputsByKey.get(key) ?? [];
    if (!bilateralInputs.length && baseData.ledgersByContributorKey.has(key)) {
      rawInputsByContributorKey.set(key, baseRaw);
      ledgersByContributorKey.set(key, baseData.ledgersByContributorKey.get(key)!);
      continue;
    }
    const combinedBackfills = [...baseRaw.backfills, ...bilateralInputs];
    rawInputsByContributorKey.set(key, {
      origins: baseRaw.origins,
      applications: baseRaw.applications,
      backfills: combinedBackfills
    });
    ledgersByContributorKey.set(
      key,
      projectContributorRollingPrincipal({
        contributorKey: key,
        origins: baseRaw.origins,
        applications: baseRaw.applications,
        backfills: combinedBackfills
      })
    );
  }

  return {
    ledgersByContributorKey,
    rawInputsByContributorKey,
    contributorMetaByKey: metaByKey,
    backfillRows: baseData.backfillRows,
    bilateralSummaryByContributorKey,
    bilateralOffsetRows
  };
}

export async function loadSingleInboundRollingSnapshotWithBilateralOffsets(
  tx: Tx,
  contributorKey: string,
  options?: {
    excludeBackfillId?: string | null;
    excludeBilateralOffsetId?: string | null;
    proposedAmountYuan?: string | null;
  }
): Promise<{
  ledger: ContributorRollingPrincipalLedger;
  preview: BackfillImpactPreview | null;
  bilateralSummary: ConfirmedInboundBilateralOffsetSummary;
}> {
  const data = await loadInboundRollingDataWithBilateralOffsets(tx, {
    filterContributorKey: contributorKey,
    excludeBackfillId: options?.excludeBackfillId ?? null,
    excludeBilateralOffsetId: options?.excludeBilateralOffsetId ?? null
  });
  const ledger =
    data.ledgersByContributorKey.get(contributorKey) ??
    projectContributorRollingPrincipal({
      contributorKey,
      origins: [],
      applications: [],
      backfills: []
    });
  const bilateralSummary =
    data.bilateralSummaryByContributorKey.get(contributorKey) ?? emptyBilateralSummary();

  if (!options?.proposedAmountYuan) {
    return { ledger, preview: null, bilateralSummary };
  }

  const raw = data.rawInputsByContributorKey.get(contributorKey) ?? {
    origins: [],
    applications: [],
    backfills: []
  };
  const preview = previewPrincipalRepaymentBackfillImpact({
    contributorKey,
    origins: raw.origins,
    applications: raw.applications,
    backfills: raw.backfills,
    proposedAmountYuan: options.proposedAmountYuan
  });

  return { ledger, preview, bilateralSummary };
}
