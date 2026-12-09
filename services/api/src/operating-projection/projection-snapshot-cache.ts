import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { projectionPaymentDateCutoff } from "./projection-work-budget";
import type { ProjectionFilters, ProjectionScopeInput } from "./operating-projection.reducer";

const WATERMARK_SCHEMA_SENTINEL = "jg_proj_wm_v1";
const DEFAULT_MAX_CACHE_ENTRIES = 32;
const DEFAULT_CACHE_TTL_MS = 120_000;
const CORRECTION_WATERMARK_PAGE_LIMIT = 500;

export interface ProjectionCacheSlotKeyInput {
  scopeKind: ProjectionScopeInput["kind"];
  projectIds: readonly string[];
  filters: ProjectionFilters | undefined;
  numericProtocolVersion: 1 | 2;
  collectSourceReferenceTotals: boolean;
  allowExactCentsForClose: boolean;
  requireDetailPermission: boolean;
  detailRolesByProject: ReadonlyMap<string, readonly string[]> | undefined;
  cutoffAt: Date;
  readAt: Date;
  hasExplicitCutoff: boolean;
  hasFixedReadAt: boolean;
}

export interface ProjectionCacheEntry<TProjection, TContext> {
  watermark: string;
  cachedAtMs: number;
  projection: TProjection;
  context: TContext;
}

export interface ProjectionSnapshotCacheStats {
  size: number;
  hits: number;
  misses: number;
  invalidations: number;
  evictions: number;
}

interface WatermarkRow {
  watermarkSchema?: string;
  factWm?: string | null;
  impactWm?: string | null;
  refundWm?: string | null;
  attrWm?: string | null;
  cashLinkWm?: string | null;
  affiliateWm?: string | null;
  companyWm?: string | null;
  clearingWm?: string | null;
  reserveWm?: string | null;
  disputeWm?: string | null;
  takeoverWm?: string | null;
  projectWm?: string | null;
  companyEntityVersionWm?: string | null;
  fundAccountWm?: string | null;
  expenseCostBearingWm?: string | null;
  cashReturnWm?: string | null;
  offlineBackfillWm?: string | null;
}

function canonicalFilters(filters: ProjectionFilters | undefined): Record<string, string | null> {
  if (!filters) return {};
  const entries = Object.entries(filters)
    .filter(([, value]) => value !== undefined && value !== null && value !== "")
    .sort(([left], [right]) => left.localeCompare(right));
  return Object.fromEntries(entries.map(([key, value]) => [key, String(value)]));
}

export function buildProjectionCacheSlotKey(input: ProjectionCacheSlotKeyInput): string {
  const sortedProjectIds = [...input.projectIds].sort();
  const detailRoles = input.requireDetailPermission && input.detailRolesByProject
    ? sortedProjectIds.map((projectId) => [
        projectId,
        [...(input.detailRolesByProject?.get(projectId) ?? [])].sort()
      ])
    : null;
  const payload = {
    v: 1,
    scopeKind: input.scopeKind,
    projectIds: sortedProjectIds,
    filters: canonicalFilters(input.filters),
    numericProtocolVersion: input.numericProtocolVersion,
    collectSourceReferenceTotals: input.collectSourceReferenceTotals,
    allowExactCentsForClose: input.allowExactCentsForClose,
    requireDetailPermission: input.requireDetailPermission,
    detailRoles,
    cutoffKey: input.hasExplicitCutoff
      ? input.cutoffAt.toISOString()
      : `live:${chinaDateOnly(input.cutoffAt)}`,
    readAtKey: input.hasFixedReadAt ? input.readAt.toISOString() : "live"
  };
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

async function readCorrectionWatermark(
  tx: Prisma.TransactionClient,
  projectIds: readonly string[],
  readAt: Date
): Promise<string | null> {
  const digests: string[] = [];
  for (const projectId of [...projectIds].sort()) {
    const executionIds: string[] = [];
    let afterExecutionId: string | null = null;
    for (;;) {
      const rows = await tx.$queryRaw<Array<{ execution_id: string }>>(Prisma.sql`
        SELECT execution_id
        FROM public.jg_find_payment_projection_correction_executions_v1(
          ${projectId},
          ${readAt},
          ${afterExecutionId},
          ${CORRECTION_WATERMARK_PAGE_LIMIT}::integer
        )
      `);
      if (!Array.isArray(rows) || rows.length === 0) break;
      for (const row of rows) {
        if (typeof row?.execution_id === "string") {
          executionIds.push(row.execution_id);
        }
      }
      if (rows.length < CORRECTION_WATERMARK_PAGE_LIMIT) break;
      afterExecutionId = executionIds[executionIds.length - 1] ?? null;
      if (!afterExecutionId) break;
    }

    if (executionIds.length === 0) {
      digests.push(`${projectId}:0`);
      continue;
    }

    const corrParts: string[] = [];
    for (let offset = 0; offset < executionIds.length; offset += CORRECTION_WATERMARK_PAGE_LIMIT) {
      const batch = executionIds.slice(offset, offset + CORRECTION_WATERMARK_PAGE_LIMIT);
      const corrections = await tx.$queryRaw<
        Array<{ correction_id: string; original_amount: bigint; corrected_amount: bigint }>
      >(Prisma.sql`
        SELECT correction_id, original_amount, corrected_amount
        FROM public.jg_read_payment_projection_corrections_v1(
          ${projectId},
          ARRAY[${Prisma.join(batch)}]::text[],
          ${readAt}
        )
      `);
      for (const item of corrections) {
        corrParts.push(`${item.correction_id}:${item.original_amount}:${item.corrected_amount}`);
      }
    }
    corrParts.sort();
    digests.push(`${projectId}:${executionIds.length}:${corrParts.join(",")}`);
  }
  return digests.join("|");
}

/**
 * Reads a transactionally exact MVCC ledger watermark inside the caller's READ ONLY RepeatableRead
 * transaction. Uses only tables, columns, and SECURITY DEFINER functions already queried by
 * OperatingProjectionService so least-privilege runtime roles (`jiangkong_runtime`) never require
 * any additional grants.
 *
 * Returns `null` when running against minimal unit-test mocks or when the watermark cannot be
 * verified, causing the caller to fall back cleanly to uncached authoritative computation.
 */
export async function readProjectionLedgerWatermark(
  tx: Prisma.TransactionClient,
  input: {
    projectIds: readonly string[];
    cutoffAt: Date;
    readAt: Date;
    companyEntityId?: string;
    includeDetailTables: boolean;
  }
): Promise<string | null> {
  if (!input.projectIds.length) return null;
  const sortedProjectIds = [...input.projectIds].sort();
  const paymentCutoffAt = projectionPaymentDateCutoff(input.cutoffAt);

  const rows = await tx.$queryRaw<WatermarkRow[]>(Prisma.sql`
    SELECT
      ${WATERMARK_SCHEMA_SENTINEL}::text AS "watermarkSchema",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '')
          || ':' || COALESCE(COUNT(*) FILTER (
            WHERE "occurredAt" <= ${input.cutoffAt}
               OR ("sourceType" = 'payment_execution' AND "occurredAt" <= ${paymentCutoffAt})
          )::text, '0')
        FROM "OperatingFact"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND status = 'confirmed'
          AND "confirmedAt" <= ${input.readAt}
          AND "createdAt" <= ${input.readAt}
      ) AS "factWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '')
        FROM "OperatingImpactEntry"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "impactWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '')
        FROM "PaymentExecutionRefund"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "refundWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("reviewedAt")::text, '')
        FROM "OperatingCostAttributionConfirmation"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND status = 'confirmed'
      ) AS "attrWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(p."createdAt")::text, '')
        FROM "ExpensePublicCashCostLink" l
        JOIN "RegisteredOperationalPayment" p ON p.id = l."operationalPaymentId"
        WHERE p."projectId" IN (${Prisma.join(sortedProjectIds)})
          AND p."createdAt" <= ${input.readAt}
      ) AS "cashLinkWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("endedAt")::text, '')
        FROM "ProjectAffiliateAssignment"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "affiliateWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("endedAt")::text, '')
        FROM "ProjectParticipatingCompany"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "companyWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(cc.id), '') || ':' ||
        COALESCE((SELECT COUNT(*)::text || ':' || COALESCE(MAX(cev."createdAt")::text, '')
          FROM "ClearingEventVersion" cev
          JOIN "ClearingCase" c2 ON c2.id = cev."clearingCaseId"
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0:') || ':' ||
        COALESCE((SELECT COUNT(*)::text || ':' || COALESCE(MAX(cf."confirmedAt")::text, '')
          FROM "ClearingConfirmation" cf
          JOIN "ClearingEventVersion" cev ON cev.id = cf."eventVersionId"
          JOIN "ClearingCase" c2 ON c2.id = cev."clearingCaseId"
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0:') || ':' ||
        COALESCE((SELECT COUNT(*)::text || ':' || COALESCE(MAX(ca."createdAt")::text, '')
          FROM "ClearingAllocation" ca
          JOIN "ClearingEventVersion" cev ON cev.id = ca."eventVersionId"
          JOIN "ClearingCase" c2 ON c2.id = cev."clearingCaseId"
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0:') || ':' ||
        COALESCE((SELECT COUNT(*)::text
          FROM "ClearingImpactLink" cil
          JOIN "ClearingEventVersion" cev ON cev.id = cil."eventVersionId"
          JOIN "ClearingCase" c2 ON c2.id = cev."clearingCaseId"
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0')
        FROM "ClearingCase" cc
        WHERE cc."projectId" IN (${Prisma.join(sortedProjectIds)})
      ) AS "clearingWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(e."confirmedAt")::text, '') || ':' || COALESCE(MAX(e."draftRevision")::text, '') || ':' ||
        COALESCE((SELECT COUNT(*)::text
          FROM "ProjectNecessaryExpenseReserveReplacement" rep
          JOIN "ProjectNecessaryExpenseReserveEntry" re2 ON re2.id = rep."reserveEntryId"
          JOIN "ProjectNecessaryExpenseReserve" r2 ON r2.id = re2."reserveId"
          WHERE r2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0')
        FROM "ProjectNecessaryExpenseReserveEntry" e
        JOIN "ProjectNecessaryExpenseReserve" r ON r.id = e."reserveId"
        WHERE r."projectId" IN (${Prisma.join(sortedProjectIds)})
      ) AS "reserveWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(e."confirmedAt")::text, '') || ':' || COALESCE(MAX(e."draftRevision")::text, '') || ':' ||
        COALESCE((SELECT COUNT(*)::text
          FROM "ProjectFundDisputeReplacement" rep
          JOIN "ProjectFundDisputeEntry" de2 ON de2.id = rep."disputeEntryId"
          JOIN "ProjectFundDispute" d2 ON d2.id = de2."disputeId"
          WHERE d2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0')
        FROM "ProjectFundDisputeEntry" e
        JOIN "ProjectFundDispute" d ON d.id = e."disputeId"
        WHERE d."projectId" IN (${Prisma.join(sortedProjectIds)})
      ) AS "disputeWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(a."activatedAt")::text, '') || ':' || COALESCE(MAX(c."compensatedAt")::text, '') || ':' ||
        COALESCE((SELECT COUNT(*)::text
          FROM "HistoricalFinancialTakeoverRowMapping" m
          WHERE m."projectId" IN (${Prisma.join(sortedProjectIds)})
            AND m."createdAt" <= ${input.readAt}), '0')
        FROM "HistoricalFinancialTakeoverBatch" b
        LEFT JOIN "HistoricalFinancialTakeoverActivation" a ON a."batchId" = b.id
        LEFT JOIN "HistoricalFinancialTakeoverCompensation" c ON c."batchId" = b.id
        WHERE b."projectId" IN (${Prisma.join(sortedProjectIds)})
      ) AS "takeoverWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(string_agg(code || ':' || name, ',' ORDER BY id), '')
        FROM "Project"
        WHERE id IN (${Prisma.join(sortedProjectIds)})
          AND "isActive" = TRUE
      ) AS "projectWm",
      ${input.companyEntityId
        ? Prisma.sql`(SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '')
            FROM "CompanyEntityVersion"
            WHERE "companyEntityId" = ${input.companyEntityId}
              AND "createdAt" <= ${input.readAt})`
        : input.includeDetailTables
          ? Prisma.sql`(SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '')
              FROM "CompanyEntityVersion"
              WHERE "createdAt" <= ${input.readAt})`
          : Prisma.sql`'none'::text`} AS "companyEntityVersionWm",
      ${input.includeDetailTables
        ? Prisma.sql`(SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '')
            FROM "RegisteredFundAccount"
            WHERE "createdAt" <= ${input.readAt})`
        : Prisma.sql`'none'::text`} AS "fundAccountWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("paymentSubjectAdjustedAt")::text, '') || ':' || COALESCE(MAX("updatedAt")::text, '')
        FROM "ExpenseClaim"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "costBearingCompanySpecified" = TRUE
          AND "costBearingCompanyEntityId" IS NULL
      ) AS "expenseCostBearingWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
        FROM "ProjectCashReturnRegistration"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "cashReturnWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("updatedAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
        FROM "OfflinePaidBackfillRecord"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "offlineBackfillWm"
  `);

  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || row.watermarkSchema !== WATERMARK_SCHEMA_SENTINEL) {
    return null;
  }

  const correctionWm = await readCorrectionWatermark(tx, sortedProjectIds, input.readAt);
  if (correctionWm === null) {
    return null;
  }

  return createHash("sha256")
    .update(
      JSON.stringify([
        row.factWm ?? "",
        row.impactWm ?? "",
        row.refundWm ?? "",
        row.attrWm ?? "",
        row.cashLinkWm ?? "",
        row.affiliateWm ?? "",
        row.companyWm ?? "",
        row.clearingWm ?? "",
        row.reserveWm ?? "",
        row.disputeWm ?? "",
        row.takeoverWm ?? "",
        row.projectWm ?? "",
        row.companyEntityVersionWm ?? "",
        row.fundAccountWm ?? "",
        row.expenseCostBearingWm ?? "",
        row.cashReturnWm ?? "",
        row.offlineBackfillWm ?? "",
        correctionWm
      ]),
      "utf8"
    )
    .digest("hex");
}

export class ProjectionSnapshotCache<TProjection, TContext> {
  private readonly entries = new Map<string, ProjectionCacheEntry<TProjection, TContext>>();
  private hits = 0;
  private misses = 0;
  private invalidations = 0;
  private evictions = 0;

  constructor(
    private readonly maxEntries = DEFAULT_MAX_CACHE_ENTRIES,
    private readonly ttlMs = DEFAULT_CACHE_TTL_MS,
    private readonly now: () => number = () => Date.now()
  ) {}

  hasCandidate(slotKey: string): boolean {
    const entry = this.entries.get(slotKey);
    if (!entry) return false;
    if (this.now() - entry.cachedAtMs > this.ttlMs) {
      this.entries.delete(slotKey);
      this.evictions += 1;
      return false;
    }
    return true;
  }

  match(
    slotKey: string,
    currentWatermark: string
  ): { projection: TProjection; context: TContext } | null {
    const entry = this.entries.get(slotKey);
    if (!entry) {
      this.misses += 1;
      return null;
    }
    if (this.now() - entry.cachedAtMs > this.ttlMs) {
      this.entries.delete(slotKey);
      this.evictions += 1;
      this.misses += 1;
      return null;
    }
    if (entry.watermark !== currentWatermark) {
      this.entries.delete(slotKey);
      this.invalidations += 1;
      this.misses += 1;
      return null;
    }
    // Refresh LRU order on hit.
    this.entries.delete(slotKey);
    this.entries.set(slotKey, entry);
    this.hits += 1;
    return {
      projection: structuredClone(entry.projection),
      context: structuredClone(entry.context)
    };
  }

  recordMiss(): void {
    this.misses += 1;
  }

  set(
    slotKey: string,
    watermark: string,
    projection: TProjection,
    context: TContext
  ): void {
    if (this.entries.has(slotKey)) {
      this.entries.delete(slotKey);
    }
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      this.entries.delete(oldestKey);
      this.evictions += 1;
    }
    this.entries.set(slotKey, {
      watermark,
      cachedAtMs: this.now(),
      projection: structuredClone(projection),
      context: structuredClone(context)
    });
  }

  clear(): void {
    this.entries.clear();
  }

  stats(): ProjectionSnapshotCacheStats {
    return {
      size: this.entries.size,
      hits: this.hits,
      misses: this.misses,
      invalidations: this.invalidations,
      evictions: this.evictions
    };
  }
}
