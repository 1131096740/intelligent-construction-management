import {
  buildContributorKey,
  buildPaymentAdvanceContributorKey,
  chinaDateOnly,
  parseContributorKey,
  paymentAdvanceCentsToYuan,
  previewPrincipalRepaymentBackfillImpact,
  projectContributorRollingPrincipal,
  tryBuildContributorKey,
  type BackfillImpactPreview,
  type ContributorRollingPrincipalLedger,
  type PrincipalContributorKind,
  type RollingPrincipalBackfillInput,
  type RollingPrincipalFormalApplicationInput,
  type RollingPrincipalOriginInput
} from "@jiangkong/shared-domain";
import { Prisma } from "@prisma/client";
import { RegisteredBalanceDecimal } from "../payment/registered-payment-funding";

type Tx = Prisma.TransactionClient;

export interface ContributorAutocompleteSuggestion {
  contributorKind: "person" | "other";
  contributorKey: string;
  contributorName: string;
}

export async function acquireContributorLock(
  tx: Tx,
  contributorKey: string
): Promise<void> {
  if (typeof tx.$executeRaw !== "function") {
    return;
  }
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO public."RegisteredPrincipalContributorLock" ("contributorKey", "writeRevision", "updatedAt")
    VALUES (${contributorKey}, 1, CURRENT_TIMESTAMP)
    ON CONFLICT ("contributorKey") DO UPDATE
    SET "writeRevision" = "RegisteredPrincipalContributorLock"."writeRevision" + 1,
        "updatedAt" = CURRENT_TIMESTAMP
  `);
}

export async function acquireContributorLocksInOrder(
  tx: Tx,
  contributorKeys: readonly string[]
): Promise<void> {
  const uniqueSorted = [...new Set(contributorKeys.map((k) => k.trim()).filter(Boolean))].sort();
  for (const key of uniqueSorted) {
    await acquireContributorLock(tx, key);
  }
}

export async function readOriginContributorKey(
  tx: Tx,
  sourceKind: "advance_receipt" | "payment_advance" | "proxy_payment",
  sourceId: string
): Promise<string | null> {
  if (sourceKind === "advance_receipt") {
    const row = await tx.registeredFundAdvanceReceipt.findUnique({
      where: { id: sourceId },
      select: {
        contributorKey: true,
        contributorKind: true,
        contributorId: true,
        contributorNameSnapshot: true
      }
    });
    if (!row || row.contributorKind === "unknown") return null;
    return (
      row.contributorKey ??
      tryBuildContributorKey({
        contributorKind: row.contributorKind as PrincipalContributorKind,
        contributorId: row.contributorId,
        contributorName: row.contributorNameSnapshot
      })
    );
  }

  if (sourceKind === "payment_advance") {
    const row = await tx.registeredPaymentProjectAdvance.findUnique({
      where: { executionId: sourceId },
      select: { creditorCompanyId: true }
    });
    return row ? buildPaymentAdvanceContributorKey(row.creditorCompanyId) : null;
  }

  return null;
}

export async function loadContributorAutocompleteSuggestions(
  tx: Tx
): Promise<ContributorAutocompleteSuggestion[]> {
  const advanceRows =
    typeof tx.registeredFundAdvanceReceipt?.findMany === "function"
      ? await tx.registeredFundAdvanceReceipt.findMany({
          where: {
            contributorKind: { in: ["person", "other"] },
            status: { in: ["pending_review", "returned", "confirmed"] },
            reversedAt: null,
            contributorNameSnapshot: { not: null }
          },
          select: {
            contributorKind: true,
            contributorKey: true,
            contributorNameSnapshot: true
          }
        })
      : [];

  const backfillClient = tx as unknown as {
    principalRepaymentBackfillRecord?: Prisma.TransactionClient["principalRepaymentBackfillRecord"];
  };
  const backfillRows =
    typeof backfillClient.principalRepaymentBackfillRecord?.findMany === "function"
      ? await backfillClient.principalRepaymentBackfillRecord.findMany({
          where: {
            contributorKind: { in: ["person", "other"] },
            status: { in: ["pending_review", "returned", "confirmed"] },
            reversedAt: null
          },
          select: {
            contributorKind: true,
            contributorKey: true,
            contributorNameSnapshot: true
          }
        })
      : [];

  const byKey = new Map<string, ContributorAutocompleteSuggestion>();
  for (const row of [...advanceRows, ...backfillRows]) {
    const kind = row.contributorKind;
    if (kind !== "person" && kind !== "other") continue;
    const rawName = row.contributorNameSnapshot?.trim();
    if (!rawName) continue;
    const key =
      row.contributorKey ??
      buildContributorKey({
        contributorKind: kind,
        contributorName: rawName
      });
    const parsed = parseContributorKey(key);
    const normalizedName =
      parsed.contributorKind === "person" || parsed.contributorKind === "other"
        ? parsed.value
        : rawName;
    if (!byKey.has(key)) {
      byKey.set(key, {
        contributorKind: kind,
        contributorKey: key,
        contributorName: normalizedName
      });
    }
  }

  return [...byKey.values()].sort((a, b) =>
    a.contributorKind !== b.contributorKind
      ? a.contributorKind.localeCompare(b.contributorKind)
      : a.contributorName.localeCompare(b.contributorName, "zh")
  );
}

function readSnapshotName(snapshot: Prisma.JsonValue | undefined | null): string | null {
  return snapshot &&
    typeof snapshot === "object" &&
    !Array.isArray(snapshot) &&
    typeof (snapshot as Record<string, unknown>).name === "string" &&
    ((snapshot as Record<string, unknown>).name as string).trim()
    ? ((snapshot as Record<string, unknown>).name as string).trim()
    : null;
}

function formatAccountDisplayName(account: {
  kind: string;
  scopeKey: string;
  company?: { name: string } | null;
} | null | undefined): string | null {
  if (!account) return null;
  return account.kind === "public_cash" ? "公共现金" : account.company?.name ?? account.scopeKey;
}

export interface LoadedContributorRollingData {
  ledgersByContributorKey: Map<string, ContributorRollingPrincipalLedger>;
  rawInputsByContributorKey: Map<
    string,
    {
      origins: RollingPrincipalOriginInput[];
      applications: RollingPrincipalFormalApplicationInput[];
      backfills: RollingPrincipalBackfillInput[];
    }
  >;
  contributorMetaByKey: Map<
    string,
    { contributorKind: PrincipalContributorKind; contributorName: string; contributorId: string | null }
  >;
  backfillRows: Array<{
    id: string;
    code: string;
    status: string;
    revision: number;
    contributorKey: string;
    contributorKind: string;
    contributorId: string | null;
    contributorNameSnapshot: string;
    amountYuan: string;
    paidOn: string;
    paymentChannel: string;
    openingTreatment: string;
    accountNameSnapshot: string | null;
    externalChannelLabel: string | null;
    thirdPartyPayeeEnabled: boolean;
    actualPayeeName: string | null;
    thirdPartyPayeeBasis: string | null;
    createdAt: Date;
    confirmedAt: Date | null;
  }>;
}

export async function loadAllContributorRollingData(
  tx: Tx,
  options?: {
    filterContributorKey?: string | null;
    excludeBackfillId?: string | null;
  }
): Promise<LoadedContributorRollingData> {
  const filterKey = options?.filterContributorKey?.trim() || null;

  const advanceWhere: Prisma.RegisteredFundAdvanceReceiptWhereInput = {
    status: "confirmed",
    reversedAt: null,
    historicalRepaymentStatus: { not: "full" },
    companyOwned: null,
    contributorKind: { not: "unknown" },
    contributorNameSnapshot: { not: null },
    ...(filterKey
      ? {
          OR: [{ contributorKey: filterKey }, { contributorKey: null }]
        }
      : {})
  };

  let advanceCompanyFilterId: string | null = null;
  if (filterKey && filterKey.startsWith("company:")) {
    advanceCompanyFilterId = filterKey.slice("company:".length);
  }

  const backfillClient = tx as unknown as {
    principalRepaymentBackfillRecord?: Prisma.TransactionClient["principalRepaymentBackfillRecord"];
  };

  const [rawAdvances, rawPaymentAdvances, rawPaymentAdvanceAdjustments, rawBackfills] = await Promise.all([
    typeof tx.registeredFundAdvanceReceipt?.findMany === "function"
      ? tx.registeredFundAdvanceReceipt.findMany({
          where: advanceWhere,
          include: {
            project: { select: { id: true, name: true } },
            account: {
              select: {
                kind: true,
                scopeKey: true,
                company: { select: { name: true } }
              }
            }
          }
        })
      : Promise.resolve([]),
    !filterKey || advanceCompanyFilterId
      ? typeof tx.registeredPaymentProjectAdvance?.findMany === "function"
        ? tx.registeredPaymentProjectAdvance.findMany({
            where: advanceCompanyFilterId ? { creditorCompanyId: advanceCompanyFilterId } : {},
            include: {
              project: { select: { id: true, name: true } },
              account: {
                select: {
                  kind: true,
                  scopeKey: true,
                  company: { select: { name: true } }
                }
              },
              creditorCompany: { select: { id: true, name: true } },
              execution: {
                select: {
                  paidAt: true,
                  registeredFunding: { select: { actualPayerSnapshot: true } }
                }
              }
            }
          })
        : Promise.resolve([])
      : Promise.resolve([]),
    !filterKey || advanceCompanyFilterId
      ? typeof (tx as unknown as {
          registeredPaymentProjectAdvanceAdjustment?: {
            findMany?: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
          };
        }).registeredPaymentProjectAdvanceAdjustment?.findMany === "function"
        ? (tx as unknown as {
            registeredPaymentProjectAdvanceAdjustment: {
              findMany: (args: Record<string, unknown>) => Promise<Array<{ executionId: string; amountCents: bigint }>>;
            };
          }).registeredPaymentProjectAdvanceAdjustment.findMany({
            where: advanceCompanyFilterId ? { creditorCompanyId: advanceCompanyFilterId } : {},
            select: { executionId: true, amountCents: true }
          })
        : Promise.resolve([])
      : Promise.resolve([]),
    typeof backfillClient.principalRepaymentBackfillRecord?.findMany === "function"
      ? backfillClient.principalRepaymentBackfillRecord.findMany({
          where: {
            status: { in: ["confirmed", "pending_review", "returned"] },
            ...(filterKey ? { contributorKey: filterKey } : {}),
            ...(options?.excludeBackfillId ? { id: { not: options.excludeBackfillId } } : {})
          },
          orderBy: [{ paidOn: "asc" }, { createdAt: "asc" }]
        })
      : Promise.resolve([])
  ]);

  const paymentAdvanceAdjustmentCentsByExecutionId = new Map<string, bigint>();
  for (const adj of rawPaymentAdvanceAdjustments) {
    paymentAdvanceAdjustmentCentsByExecutionId.set(
      adj.executionId,
      (paymentAdvanceAdjustmentCentsByExecutionId.get(adj.executionId) ?? 0n) + adj.amountCents
    );
  }

  const originsByKey = new Map<string, RollingPrincipalOriginInput[]>();
  const metaByKey = new Map<
    string,
    { contributorKind: PrincipalContributorKind; contributorName: string; contributorId: string | null }
  >();
  const originSourceIds: string[] = [];

  for (const row of rawAdvances) {
    const key =
      row.contributorKey ??
      tryBuildContributorKey({
        contributorKind: row.contributorKind as PrincipalContributorKind,
        contributorId: row.contributorId,
        contributorName: row.contributorNameSnapshot
      });
    if (!key) continue;
    if (filterKey && key !== filterKey) continue;

    const effectivePrincipal = new RegisteredBalanceDecimal(row.amountYuan.toFixed(4)).minus(
      row.historicalRepaidYuan.toFixed(4)
    );
    if (effectivePrincipal.lte(0)) continue;

    originSourceIds.push(row.id);
    const parsedKey = parseContributorKey(key);
    const contributorName =
      row.contributorNameSnapshot ??
      (parsedKey.contributorKind === "person" || parsedKey.contributorKind === "other"
        ? parsedKey.value
        : key);
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        contributorKind: row.contributorKind as PrincipalContributorKind,
        contributorName,
        contributorId:
          row.contributorKind === "company" || row.contributorKind === "construction_enterprise"
            ? row.contributorId
            : null
      });
    }

    const list = originsByKey.get(key) ?? [];
    list.push({
      sourceKind: "advance_receipt",
      sourceId: row.id,
      code: row.code,
      projectId: row.projectId,
      projectName: row.project?.name ?? null,
      occurredOn: row.receivedOn,
      createdAt: row.createdAt ?? row.receivedOn,
      effectivePrincipalYuan: effectivePrincipal.toFixed(4),
      originalAmountYuan: row.amountYuan.toFixed(4),
      historicalRepaidYuan: row.historicalRepaidYuan.toFixed(4),
      openingTreatment: row.openingTreatment,
      scopeKey: row.account?.scopeKey ?? null,
      accountName: formatAccountDisplayName(row.account),
      contributorName
    });
    originsByKey.set(key, list);
  }

  for (const row of rawPaymentAdvances) {
    const key = buildPaymentAdvanceContributorKey(row.creditorCompanyId);
    if (filterKey && key !== filterKey) continue;
    const adjustedCents = paymentAdvanceAdjustmentCentsByExecutionId.get(row.executionId) ?? 0n;
    const netAmountCents = row.amountCents > adjustedCents ? row.amountCents - adjustedCents : 0n;
    if (netAmountCents <= 0n) continue;
    const contributorName =
      row.creditorCompany?.name ??
      readSnapshotName(row.execution?.registeredFunding?.actualPayerSnapshot) ??
      "垫付款公司";
    const principalYuan = paymentAdvanceCentsToYuan(netAmountCents);
    originSourceIds.push(row.executionId);
    if (!metaByKey.has(key)) {
      metaByKey.set(key, {
        contributorKind: "company",
        contributorName,
        contributorId: row.creditorCompanyId
      });
    }
    const list = originsByKey.get(key) ?? [];
    list.push({
      sourceKind: "payment_advance",
      sourceId: row.executionId,
      code: null,
      projectId: row.projectId,
      projectName: row.project?.name ?? null,
      occurredOn: chinaDateOnly(row.execution?.paidAt ?? row.createdAt ?? new Date()),
      createdAt: row.createdAt ?? row.execution?.paidAt ?? new Date(),
      effectivePrincipalYuan: principalYuan,
      originalAmountYuan: principalYuan,
      historicalRepaidYuan: "0.0000",
      openingTreatment: null,
      scopeKey: row.account?.scopeKey ?? null,
      accountName: formatAccountDisplayName(row.account),
      contributorName
    });
    originsByKey.set(key, list);
  }

  const rawApplications =
    originSourceIds.length && typeof tx.registeredPrincipalReturnApplication?.findMany === "function"
      ? await tx.registeredPrincipalReturnApplication.findMany({
          where: {
            sourceKind: { in: ["advance_receipt", "payment_advance"] },
            sourceId: { in: originSourceIds }
          },
          select: {
            id: true,
            sourceKind: true,
            sourceId: true,
            status: true,
            requestedYuan: true,
            approvedYuan: true,
            paidYuan: true
          }
        })
      : [];

  const appsByOrigin = new Map<string, RollingPrincipalFormalApplicationInput[]>();
  for (const app of rawApplications) {
    if (app.sourceKind !== "advance_receipt" && app.sourceKind !== "payment_advance") continue;
    const originKey = `${app.sourceKind}\u0000${app.sourceId}`;
    const list = appsByOrigin.get(originKey) ?? [];
    list.push({
      id: app.id,
      sourceKind: app.sourceKind,
      sourceId: app.sourceId,
      status: app.status,
      requestedYuan: app.requestedYuan.toFixed(4),
      approvedYuan: app.approvedYuan ? app.approvedYuan.toFixed(4) : null,
      paidYuan: app.paidYuan.toFixed(4)
    });
    appsByOrigin.set(originKey, list);
  }

  const backfillsByKey = new Map<string, RollingPrincipalBackfillInput[]>();
  const normalizedBackfillRows: LoadedContributorRollingData["backfillRows"] = [];
  for (const row of rawBackfills) {
    if (!metaByKey.has(row.contributorKey)) {
      metaByKey.set(row.contributorKey, {
        contributorKind: row.contributorKind as PrincipalContributorKind,
        contributorName: row.contributorNameSnapshot,
        contributorId: row.contributorId
      });
    }
    const list = backfillsByKey.get(row.contributorKey) ?? [];
    list.push({
      id: row.id,
      amountYuan: row.amountYuan.toFixed(4),
      status: row.status,
      reversedAt: row.reversedAt,
      paidOn: row.paidOn
    });
    backfillsByKey.set(row.contributorKey, list);
    normalizedBackfillRows.push({
      id: row.id,
      code: row.code,
      status: row.status,
      revision: row.revision,
      contributorKey: row.contributorKey,
      contributorKind: row.contributorKind,
      contributorId: row.contributorId,
      contributorNameSnapshot: row.contributorNameSnapshot,
      amountYuan: row.amountYuan.toFixed(4),
      paidOn: row.paidOn,
      paymentChannel: row.paymentChannel,
      openingTreatment: row.openingTreatment,
      accountNameSnapshot: row.accountNameSnapshot,
      externalChannelLabel: row.externalChannelLabel,
      thirdPartyPayeeEnabled: row.thirdPartyPayeeEnabled,
      actualPayeeName: row.actualPayeeName,
      thirdPartyPayeeBasis: row.thirdPartyPayeeBasis,
      createdAt: row.createdAt,
      confirmedAt: row.confirmedAt
    });
  }

  const allKeys = new Set<string>([...originsByKey.keys(), ...backfillsByKey.keys()]);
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
    const origins = originsByKey.get(key) ?? [];
    const backfills = backfillsByKey.get(key) ?? [];
    const applications: RollingPrincipalFormalApplicationInput[] = [];
    for (const origin of origins) {
      const originApps = appsByOrigin.get(`${origin.sourceKind}\u0000${origin.sourceId}`);
      if (originApps) applications.push(...originApps);
    }
    rawInputsByContributorKey.set(key, { origins, applications, backfills });
    ledgersByContributorKey.set(
      key,
      projectContributorRollingPrincipal({
        contributorKey: key,
        origins,
        applications,
        backfills
      })
    );
  }

  return {
    ledgersByContributorKey,
    rawInputsByContributorKey,
    contributorMetaByKey: metaByKey,
    backfillRows: normalizedBackfillRows
  };
}

export async function loadSingleContributorRollingSnapshot(
  tx: Tx,
  contributorKey: string,
  options?: {
    excludeBackfillId?: string | null;
    proposedAmountYuan?: string | null;
  }
): Promise<{
  ledger: ContributorRollingPrincipalLedger;
  preview: BackfillImpactPreview | null;
}> {
  const data = await loadAllContributorRollingData(tx, {
    filterContributorKey: contributorKey,
    excludeBackfillId: options?.excludeBackfillId ?? null
  });
  const ledger = data.ledgersByContributorKey.get(contributorKey) ??
    projectContributorRollingPrincipal({
      contributorKey,
      origins: [],
      applications: [],
      backfills: []
    });

  if (!options?.proposedAmountYuan) {
    return { ledger, preview: null };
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

  return { ledger, preview };
}
