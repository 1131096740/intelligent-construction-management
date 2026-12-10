import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { chinaDateOnly } from "@jiangkong/shared-domain";
import { projectionPaymentDateCutoff } from "./projection-work-budget";
import type { ProjectionFilters, ProjectionScopeInput } from "./operating-projection.reducer";

const WATERMARK_SCHEMA_SENTINEL = "jg_proj_wm_v1";
const FAST_WATERMARK_SCHEMA_SENTINEL = "jg_proj_fast_wm_v2";
const GLOBAL_WATERMARK_PROJECT_ID = "__GLOBAL__";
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
  contextHydrated: boolean;
}

export interface ProjectionSnapshotCacheStats {
  size: number;
  hits: number;
  misses: number;
  invalidations: number;
  evictions: number;
  persistedHits: number;
  singleFlightCoalesced: number;
  fastWatermarkReads: number;
  legacyWatermarkFallbacks: number;
}

export interface ProjectionWatermarkState {
  digest: string;
  source: "fast_watermark" | "legacy_mvcc";
  globalVersion: bigint | null;
  projectVersions: ReadonlyMap<string, bigint>;
  projectMetadataDigest: string | null;
  expiredBoundaryProjectIds?: readonly string[];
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
  nonOperatingIncomeWm?: string | null;
}

interface FastWatermarkProjectEntry {
  projectId: string;
  code: string;
  name: string;
  version: string | number;
  crossedBoundary: boolean;
}

interface FastWatermarkRow {
  watermarkSchema?: string;
  globalVersion?: bigint | number | string | null;
  projectRows?: FastWatermarkProjectEntry[] | string | null;
  nonOperatingIncomeWm?: string | null;
  clearingReconciliationWm?: string | null;
}

/**
 * Atomically increments `ProjectLedgerWatermark.version` inside the caller's write
 * transaction for source tables without Migration #386 triggers (such as
 * `NonOperatingIncomeRegistration` and the 7 `jg_pol275_owner`-owned
 * `ClearingReconciliation*` tables). Safe no-op in unit-test mocks without
 * `projectLedgerWatermark` or `$executeRaw`.
 */
export async function bumpProjectLedgerWatermarks(
  tx: Prisma.TransactionClient,
  projectIds: readonly (string | null | undefined)[]
): Promise<void> {
  const uniqueIds = [
    ...new Set(
      projectIds
        .filter((id): id is string => typeof id === "string" && id.trim().length > 0)
        .map((id) => id.trim())
    )
  ].sort();
  if (uniqueIds.length === 0) return;
  if (!hasFastWatermarkDelegate(tx) || typeof tx.$executeRaw !== "function") return;
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO public."ProjectLedgerWatermark" ("projectId", "version", "updatedAt")
    SELECT pid, 1, CURRENT_TIMESTAMP
    FROM unnest(${uniqueIds}::text[]) AS pid
    ORDER BY pid
    ON CONFLICT ("projectId") DO UPDATE
    SET "version" = public."ProjectLedgerWatermark"."version" + 1,
        "updatedAt" = CURRENT_TIMESTAMP
  `);
}

export function isFastProjectionWatermarkEnabled(): boolean {
  return process.env.OPERATING_PROJECTION_FAST_WATERMARK_ENABLED !== "false";
}

export function hasFastWatermarkDelegate(client: unknown): boolean {
  if (!client || typeof client !== "object") return false;
  const candidate = (
    client as {
      projectLedgerWatermark?: { findUnique?: unknown };
    }
  ).projectLedgerWatermark;
  return typeof candidate?.findUnique === "function";
}

function freezeCollectionMutator(target: object, method: string): void {
  if (Object.isFrozen(target) || Object.prototype.hasOwnProperty.call(target, method)) {
    return;
  }
  Object.defineProperty(target, method, {
    value: () => {
      throw new TypeError(`经营投影缓存快照为只读对象，禁止调用 ${method}`);
    },
    writable: false,
    configurable: false
  });
}

/**
 * Recursively freezes a cached projection/context object graph in place so warm hits
 * can be served in O(1) without synchronous multi-MB `structuredClone` event-loop stalls.
 * `Map` and `Set` mutator methods are explicitly sealed so caller code can never
 * silently mutate shared cache state.
 */
export function deepFreezeSnapshot<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || value === undefined || typeof value !== "object") {
    return value;
  }
  const obj = value as unknown as object;
  if (seen.has(obj) || Object.isFrozen(obj)) {
    return value;
  }
  seen.add(obj);

  if (obj instanceof Date) {
    freezeCollectionMutator(obj, "setTime");
    freezeCollectionMutator(obj, "setFullYear");
    freezeCollectionMutator(obj, "setUTCFullYear");
    return Object.freeze(value);
  }

  if (obj instanceof Map) {
    for (const [k, v] of obj.entries()) {
      deepFreezeSnapshot(k, seen);
      deepFreezeSnapshot(v, seen);
    }
    freezeCollectionMutator(obj, "set");
    freezeCollectionMutator(obj, "delete");
    freezeCollectionMutator(obj, "clear");
    return Object.freeze(value);
  }

  if (obj instanceof Set) {
    for (const item of obj.values()) {
      deepFreezeSnapshot(item, seen);
    }
    freezeCollectionMutator(obj, "add");
    freezeCollectionMutator(obj, "delete");
    freezeCollectionMutator(obj, "clear");
    return Object.freeze(value);
  }

  if (Array.isArray(obj)) {
    for (let index = 0; index < obj.length; index += 1) {
      deepFreezeSnapshot(obj[index], seen);
    }
    return Object.freeze(value);
  }

  for (const key of Object.keys(obj)) {
    deepFreezeSnapshot((obj as Record<string, unknown>)[key], seen);
  }
  return Object.freeze(value);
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

function parseFastProjectRows(raw: FastWatermarkRow["projectRows"]): FastWatermarkProjectEntry[] | null {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as FastWatermarkProjectEntry[]) : null;
    } catch {
      return null;
    }
  }
  return null;
}

/**
 * O(1) transactional watermark probe: reads `ProjectLedgerWatermark` by PK for
 * `'__GLOBAL__'` and the requested projects together with active `Project` metadata
 * (`code`, `name`) in a single indexed SQL query.
 *
 * Returns `null` when fast watermarks are disabled, when running against minimal unit-test
 * mocks without `ProjectLedgerWatermark`, or when a future intraday boundary (`nextBoundaryAt`)
 * has crossed `readAt` (triggering automatic fallback to the legacy MVCC watermark).
 */
async function tryReadFastProjectionWatermark(
  tx: Prisma.TransactionClient,
  sortedProjectIds: readonly string[],
  readAt: Date
): Promise<
  | { kind: "ok"; state: ProjectionWatermarkState }
  | { kind: "crossed_boundary"; expiredBoundaryProjectIds: string[] }
  | { kind: "unavailable" }
> {
  if (!isFastProjectionWatermarkEnabled()) return { kind: "unavailable" };

  const readAtIso = readAt.toISOString();
  const rows = await tx.$queryRaw<FastWatermarkRow[]>(Prisma.sql`
    SELECT
      ${FAST_WATERMARK_SCHEMA_SENTINEL}::text AS "watermarkSchema",
      (SELECT w."version"
         FROM public."ProjectLedgerWatermark" w
         WHERE w."projectId" = ${GLOBAL_WATERMARK_PROJECT_ID}) AS "globalVersion",
      COALESCE(
        (SELECT jsonb_agg(
          jsonb_build_object(
            'projectId', p."id",
            'code', p."code",
            'name', p."name",
            'version', COALESCE(w."version", 0)::text,
            'crossedBoundary', (
              w."nextBoundaryAt" IS NOT NULL
              AND w."nextBoundaryAt" <= (${readAtIso}::timestamptz AT TIME ZONE 'UTC')::TIMESTAMP(3)
            )
          )
          ORDER BY p."id"
        )
        FROM public."Project" p
        LEFT JOIN public."ProjectLedgerWatermark" w ON w."projectId" = p."id"
        WHERE p."id" IN (${Prisma.join(sortedProjectIds)})
          AND p."isActive" = TRUE),
        '[]'::jsonb
      ) AS "projectRows",
      (SELECT COUNT(*)::text || ':' || COALESCE(COUNT(*) FILTER (WHERE status = 'confirmed')::text, '0') || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("updatedAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
         FROM public."NonOperatingIncomeRegistration"
         WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
           AND "createdAt" <= ${readAt}) AS "nonOperatingIncomeWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(s."sealedAt")::text, '') || ':' || COALESCE(MAX(s."decisionEventVersionId"), '')
         FROM public."ClearingReconciliationDecisionSeal" s
         JOIN public."ClearingCase" c ON c."id" = s."clearingCaseId"
         WHERE c."projectId" IN (${Prisma.join(sortedProjectIds)})) AS "clearingReconciliationWm"
  `);

  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (
    !row ||
    row.watermarkSchema !== FAST_WATERMARK_SCHEMA_SENTINEL ||
    row.globalVersion === null ||
    row.globalVersion === undefined
  ) {
    return { kind: "unavailable" };
  }

  const parsedProjects = parseFastProjectRows(row.projectRows);
  if (!parsedProjects) return { kind: "unavailable" };

  const globalVersion = BigInt(row.globalVersion);
  const projectVersions = new Map<string, bigint>();
  const metadataParts: string[] = [];
  const versionParts: string[] = [];
  const expiredBoundaryProjectIds: string[] = [];

  for (const entry of parsedProjects) {
    if (!entry || typeof entry.projectId !== "string") return { kind: "unavailable" };
    if (entry.crossedBoundary) {
      expiredBoundaryProjectIds.push(entry.projectId);
      continue;
    }
    const version = BigInt(entry.version ?? 0);
    projectVersions.set(entry.projectId, version);
    metadataParts.push(`${entry.projectId}:${entry.code ?? ""}:${entry.name ?? ""}`);
    versionParts.push(`${entry.projectId}:${version.toString()}`);
  }

  if (expiredBoundaryProjectIds.length > 0) {
    // A future-dated fact, affiliate assignment, or operational payment boundary crossed readAt;
    // fall back to exact MVCC watermark calculation and report expired projects for boundary advance.
    return { kind: "crossed_boundary", expiredBoundaryProjectIds };
  }

  const projectMetadataDigest = createHash("sha256")
    .update(
      JSON.stringify({
        v: 2,
        metadataParts,
        nonOperatingIncomeWm: row.nonOperatingIncomeWm ?? "",
        clearingReconciliationWm: row.clearingReconciliationWm ?? ""
      }),
      "utf8"
    )
    .digest("hex");

  const digest = createHash("sha256")
    .update(
      JSON.stringify([
        FAST_WATERMARK_SCHEMA_SENTINEL,
        globalVersion.toString(),
        versionParts,
        projectMetadataDigest
      ]),
      "utf8"
    )
    .digest("hex");

  return {
    kind: "ok",
    state: {
      digest,
      source: "fast_watermark",
      globalVersion,
      projectVersions,
      projectMetadataDigest
    }
  };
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

async function readLegacyProjectionLedgerWatermark(
  tx: Prisma.TransactionClient,
  input: {
    sortedProjectIds: readonly string[];
    cutoffAt: Date;
    readAt: Date;
    companyEntityId?: string;
    includeDetailTables: boolean;
  }
): Promise<ProjectionWatermarkState | null> {
  const { sortedProjectIds } = input;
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
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0') || ':' ||
        COALESCE((SELECT COUNT(*)::text || ':' || COALESCE(MAX(s."sealedAt")::text, '') || ':' || COALESCE(MAX(s."decisionEventVersionId"), '')
          FROM "ClearingReconciliationDecisionSeal" s
          JOIN "ClearingCase" c2 ON c2.id = s."clearingCaseId"
          WHERE c2."projectId" IN (${Prisma.join(sortedProjectIds)})), '0::')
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
      (SELECT COUNT(*)::text || ':' || COALESCE(COUNT(*) FILTER (WHERE status = 'confirmed')::text, '0') || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("updatedAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
        FROM "ProjectCashReturnRegistration"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "cashReturnWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX("updatedAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
        FROM "OfflinePaidBackfillRecord"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "offlineBackfillWm",
      (SELECT COUNT(*)::text || ':' || COALESCE(COUNT(*) FILTER (WHERE status = 'confirmed')::text, '0') || ':' || COALESCE(MAX("createdAt")::text, '') || ':' || COALESCE(MAX("updatedAt")::text, '') || ':' || COALESCE(MAX("confirmedAt")::text, '') || ':' || COALESCE(MAX("reversedAt")::text, '')
        FROM "NonOperatingIncomeRegistration"
        WHERE "projectId" IN (${Prisma.join(sortedProjectIds)})
          AND "createdAt" <= ${input.readAt}
      ) AS "nonOperatingIncomeWm"
  `);

  const row = Array.isArray(rows) ? rows[0] : undefined;
  if (!row || row.watermarkSchema !== WATERMARK_SCHEMA_SENTINEL) {
    return null;
  }

  const correctionWm = await readCorrectionWatermark(tx, sortedProjectIds, input.readAt);
  if (correctionWm === null) {
    return null;
  }

  const digest = createHash("sha256")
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
        row.nonOperatingIncomeWm ?? "",
        correctionWm
      ]),
      "utf8"
    )
    .digest("hex");

  return {
    digest,
    source: "legacy_mvcc",
    globalVersion: null,
    projectVersions: new Map(),
    projectMetadataDigest: null
  };
}

/**
 * Reads a transactionally exact MVCC ledger watermark inside the caller's READ ONLY
 * RepeatableRead transaction. Prefers the O(1) `ProjectLedgerWatermark` PK lookup
 * (1 SQL query, zero correlated subqueries) and falls back cleanly to the legacy
 * 17-table MVCC scan when disabled, on future-dated boundaries, or in minimal mocks.
 */
export async function readProjectionWatermarkState(
  tx: Prisma.TransactionClient,
  input: {
    projectIds: readonly string[];
    cutoffAt: Date;
    readAt: Date;
    companyEntityId?: string;
    includeDetailTables: boolean;
  }
): Promise<ProjectionWatermarkState | null> {
  if (!input.projectIds.length) return null;
  const sortedProjectIds = [...input.projectIds].sort();

  let expiredBoundaryProjectIds: string[] | undefined;
  if (hasFastWatermarkDelegate(tx)) {
    const fastProbe = await tryReadFastProjectionWatermark(tx, sortedProjectIds, input.readAt);
    if (fastProbe.kind === "ok") {
      return fastProbe.state;
    }
    if (fastProbe.kind === "crossed_boundary") {
      expiredBoundaryProjectIds = fastProbe.expiredBoundaryProjectIds;
    }
  }

  const legacyState = await readLegacyProjectionLedgerWatermark(tx, {
    sortedProjectIds,
    cutoffAt: input.cutoffAt,
    readAt: input.readAt,
    companyEntityId: input.companyEntityId,
    includeDetailTables: input.includeDetailTables
  });
  if (!legacyState) return null;
  return expiredBoundaryProjectIds?.length
    ? { ...legacyState, expiredBoundaryProjectIds }
    : legacyState;
}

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
  const state = await readProjectionWatermarkState(tx, input);
  return state?.digest ?? null;
}

export interface SingleFlightLeaderHandle<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
  finish: () => void;
}

/**
 * Bounded Single-Flight coalescer keyed by `${cacheSlotKey}:${watermark}` so concurrent
 * cache misses on the exact same MVCC watermark perform ONE authoritative rebuild instead
 * of a thundering herd.
 */
export class ProjectionSingleFlight<T> {
  private readonly inflight = new Map<string, Promise<T>>();

  get(key: string): Promise<T> | undefined {
    return this.inflight.get(key);
  }

  size(): number {
    return this.inflight.size;
  }

  begin(key: string): SingleFlightLeaderHandle<T> {
    let resolveFn!: (value: T) => void;
    let rejectFn!: (error: unknown) => void;
    const promise = new Promise<T>((resolve, reject) => {
      resolveFn = resolve;
      rejectFn = reject;
    });
    // Prevent unhandled rejection warnings if a leader fails with zero attached followers.
    promise.catch(() => undefined);
    this.inflight.set(key, promise);
    let finished = false;
    return {
      promise,
      resolve: (value: T) => {
        if (!finished) {
          finished = true;
          if (this.inflight.get(key) === promise) {
            this.inflight.delete(key);
          }
          resolveFn(value);
        }
      },
      reject: (error: unknown) => {
        if (!finished) {
          finished = true;
          if (this.inflight.get(key) === promise) {
            this.inflight.delete(key);
          }
          rejectFn(error);
        }
      },
      finish: () => {
        if (!finished) {
          finished = true;
          if (this.inflight.get(key) === promise) {
            this.inflight.delete(key);
          }
        }
      }
    };
  }

  clear(): void {
    this.inflight.clear();
  }
}

export class ProjectionSnapshotCache<TProjection, TContext> {
  private readonly entries = new Map<string, ProjectionCacheEntry<TProjection, TContext>>();
  private hits = 0;
  private misses = 0;
  private invalidations = 0;
  private evictions = 0;
  private persistedHits = 0;
  private singleFlightCoalesced = 0;
  private fastWatermarkReads = 0;
  private legacyWatermarkFallbacks = 0;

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
    currentWatermark: string,
    options?: { requireFullContext?: boolean }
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
    if (options?.requireFullContext && !entry.contextHydrated) {
      // Do not serve a hollow Tier-2 persisted context to callers needing hydrated
      // readContext fields (e.g. readAdditional); keep the overview entry intact and miss.
      this.misses += 1;
      return null;
    }
    // Refresh LRU order on hit. Zero structuredClone: entry is deeply frozen read-only.
    this.entries.delete(slotKey);
    this.entries.set(slotKey, entry);
    this.hits += 1;
    return {
      projection: entry.projection,
      context: entry.context
    };
  }

  recordMiss(): void {
    this.misses += 1;
  }

  recordPersistedHit(): void {
    this.persistedHits += 1;
  }

  recordSingleFlightCoalesced(): void {
    this.singleFlightCoalesced += 1;
  }

  recordWatermarkSource(source: ProjectionWatermarkState["source"]): void {
    if (source === "fast_watermark") {
      this.fastWatermarkReads += 1;
    } else {
      this.legacyWatermarkFallbacks += 1;
    }
  }

  set(
    slotKey: string,
    watermark: string,
    projection: TProjection,
    context: TContext,
    options?: { contextHydrated?: boolean }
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
      projection: deepFreezeSnapshot(projection),
      context: deepFreezeSnapshot(context),
      contextHydrated: options?.contextHydrated ?? true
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
      evictions: this.evictions,
      persistedHits: this.persistedHits,
      singleFlightCoalesced: this.singleFlightCoalesced,
      fastWatermarkReads: this.fastWatermarkReads,
      legacyWatermarkFallbacks: this.legacyWatermarkFallbacks
    };
  }
}
