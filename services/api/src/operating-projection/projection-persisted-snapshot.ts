import { Logger } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import type {
  OperatingProjectionReadModel,
  OperatingProjectionV2ReadModel
} from "./operating-projection.reducer";

export const PERSISTED_SNAPSHOT_SCHEMA = "jg_proj_persisted_v2";
const logger = new Logger("OperatingProjectionPersistedSnapshot");

type PersistedEnvelope<TProjection> = {
  _schema: typeof PERSISTED_SNAPSHOT_SCHEMA;
  projection: TProjection;
};

type PersistedSnapshotRow = {
  businessDate: string;
  projectWatermarkVersion: bigint;
  globalWatermarkVersion: bigint;
  projectMetadataDigest: string;
  contextFingerprint: string;
  projectionPayload: Prisma.JsonValue;
};

export function isPersistedProjectionSnapshotEnabled(): boolean {
  return process.env.OPERATING_PROJECTION_PERSISTED_SNAPSHOT_ENABLED !== "false";
}

export function hasPersistedSnapshotDelegate(client: unknown): boolean {
  if (!client || typeof client !== "object") return false;
  const candidate = (
    client as {
      projectOperatingProjectionSnapshot?: { findUnique?: unknown };
    }
  ).projectOperatingProjectionSnapshot;
  return typeof candidate?.findUnique === "function";
}

export interface ReadPersistedProjectSnapshotInput {
  projectId: string;
  numericProtocolVersion: 1 | 2;
  businessDate: string;
  projectWatermarkVersion: bigint;
  globalWatermarkVersion: bigint;
  projectMetadataDigest: string;
}

export interface PersistedProjectSnapshotHit<
  TProjection extends OperatingProjectionReadModel | OperatingProjectionV2ReadModel
> {
  projection: TProjection;
  contextFingerprint: string;
}

/**
 * Reads a persisted single-project live overview snapshot by primary key
 * `(projectId, numericProtocolVersion)` inside the caller's read-only transaction.
 *
 * Strictly fail-closed: returns `null` if the persisted row is missing, belongs to a
 * different business date, has a mismatched project/global watermark version or project
 * metadata digest, or fails schema validation.
 */
export async function readPersistedProjectSnapshot<
  TProjection extends OperatingProjectionReadModel | OperatingProjectionV2ReadModel
>(
  tx: Prisma.TransactionClient,
  input: ReadPersistedProjectSnapshotInput
): Promise<PersistedProjectSnapshotHit<TProjection> | null> {
  if (!isPersistedProjectionSnapshotEnabled() || !hasPersistedSnapshotDelegate(tx)) {
    return null;
  }
  const delegate = (
    tx as unknown as {
      projectOperatingProjectionSnapshot: {
        findUnique: (args: {
          where: {
            projectId_numericProtocolVersion: {
              projectId: string;
              numericProtocolVersion: number;
            };
          };
          select: {
            businessDate: true;
            projectWatermarkVersion: true;
            globalWatermarkVersion: true;
            projectMetadataDigest: true;
            contextFingerprint: true;
            projectionPayload: true;
          };
        }) => Promise<PersistedSnapshotRow | null>;
      };
    }
  ).projectOperatingProjectionSnapshot;

  const row = await delegate.findUnique({
    where: {
      projectId_numericProtocolVersion: {
        projectId: input.projectId,
        numericProtocolVersion: input.numericProtocolVersion
      }
    },
    select: {
      businessDate: true,
      projectWatermarkVersion: true,
      globalWatermarkVersion: true,
      projectMetadataDigest: true,
      contextFingerprint: true,
      projectionPayload: true
    }
  });
  if (!row) return null;

  if (
    row.businessDate !== input.businessDate ||
    BigInt(row.projectWatermarkVersion) !== input.projectWatermarkVersion ||
    BigInt(row.globalWatermarkVersion) !== input.globalWatermarkVersion ||
    row.projectMetadataDigest !== input.projectMetadataDigest
  ) {
    return null;
  }

  const envelope = row.projectionPayload;
  if (
    !envelope ||
    typeof envelope !== "object" ||
    Array.isArray(envelope) ||
    (envelope as Record<string, unknown>)._schema !== PERSISTED_SNAPSHOT_SCHEMA
  ) {
    return null;
  }

  const projection = (envelope as Record<string, unknown>).projection;
  if (!projection || typeof projection !== "object" || Array.isArray(projection)) {
    return null;
  }
  const expectedSchema =
    input.numericProtocolVersion === 2
      ? "operating_projection/V2"
      : "operating_projection/V1";
  if ((projection as Record<string, unknown>).schema !== expectedSchema) {
    return null;
  }

  return {
    projection: projection as TProjection,
    contextFingerprint: row.contextFingerprint
  };
}

export interface PersistProjectSnapshotInput {
  projectId: string;
  numericProtocolVersion: 1 | 2;
  businessDate: string;
  projectWatermarkVersion: bigint;
  globalWatermarkVersion: bigint;
  projectMetadataDigest: string;
  contextFingerprint: string;
  projection: OperatingProjectionReadModel | OperatingProjectionV2ReadModel;
  computedAt: Date;
}

/**
 * Persists a freshly computed live single-project overview snapshot outside the
 * caller's READ ONLY transaction using a monotonic conditional upsert so an older
 * slow rebuild can never overwrite a newer watermark's persisted snapshot.
 */
export async function persistProjectSnapshot(
  prisma: Pick<Prisma.TransactionClient, "$executeRaw"> & {
    projectOperatingProjectionSnapshot?: unknown;
  },
  input: PersistProjectSnapshotInput
): Promise<boolean> {
  if (
    !isPersistedProjectionSnapshotEnabled() ||
    !hasPersistedSnapshotDelegate(prisma) ||
    typeof prisma.$executeRaw !== "function"
  ) {
    return false;
  }

  // Strip companyTransferBalances (always refreshed live) before persisting.
  const projectionBody = { ...input.projection };
  delete projectionBody.companyTransferBalances;
  const envelope: PersistedEnvelope<typeof projectionBody> = {
    _schema: PERSISTED_SNAPSHOT_SCHEMA,
    projection: projectionBody
  };
  const payloadJson = JSON.stringify(envelope);

  try {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO public."ProjectOperatingProjectionSnapshot" (
        "projectId",
        "numericProtocolVersion",
        "businessDate",
        "projectWatermarkVersion",
        "globalWatermarkVersion",
        "projectMetadataDigest",
        "contextFingerprint",
        "projectionPayload",
        "computedAt",
        "updatedAt"
      )
      VALUES (
        ${input.projectId},
        ${input.numericProtocolVersion}::smallint,
        ${input.businessDate},
        ${input.projectWatermarkVersion},
        ${input.globalWatermarkVersion},
        ${input.projectMetadataDigest},
        ${input.contextFingerprint},
        ${payloadJson}::jsonb,
        ${input.computedAt},
        CURRENT_TIMESTAMP
      )
      ON CONFLICT ("projectId", "numericProtocolVersion") DO UPDATE
      SET
        "businessDate" = EXCLUDED."businessDate",
        "projectWatermarkVersion" = EXCLUDED."projectWatermarkVersion",
        "globalWatermarkVersion" = EXCLUDED."globalWatermarkVersion",
        "projectMetadataDigest" = EXCLUDED."projectMetadataDigest",
        "contextFingerprint" = EXCLUDED."contextFingerprint",
        "projectionPayload" = EXCLUDED."projectionPayload",
        "computedAt" = EXCLUDED."computedAt",
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE public."ProjectOperatingProjectionSnapshot"."projectionPayload"->>'_schema' IS DISTINCT FROM ${PERSISTED_SNAPSHOT_SCHEMA}
         OR public."ProjectOperatingProjectionSnapshot"."businessDate" < EXCLUDED."businessDate"
         OR (
           public."ProjectOperatingProjectionSnapshot"."businessDate" = EXCLUDED."businessDate"
           AND (
             public."ProjectOperatingProjectionSnapshot"."projectWatermarkVersion" < EXCLUDED."projectWatermarkVersion"
             OR (
               public."ProjectOperatingProjectionSnapshot"."projectWatermarkVersion" = EXCLUDED."projectWatermarkVersion"
               AND public."ProjectOperatingProjectionSnapshot"."globalWatermarkVersion" <= EXCLUDED."globalWatermarkVersion"
             )
           )
         )
    `);
    return true;
  } catch (error) {
    logger.warn(
      `跳过持久化经营投影快照（projectId=${input.projectId}）：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}

/**
 * Advances expired `ProjectLedgerWatermark.nextBoundaryAt` rows outside the caller's
 * READ ONLY transaction so a project whose future-dated boundary has passed immediately
 * returns to the O(1) fast watermark path even when no subsequent ledger writes occur.
 *
 * Strictly compares Prisma TIMESTAMP(3) (UTC) columns against UTC
 * `(CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)` so session TimeZone (e.g.
 * `Asia/Shanghai`) never shifts intraday boundaries.
 */
export async function advanceExpiredProjectBoundaries(
  prisma: Pick<Prisma.TransactionClient, "$executeRaw"> & {
    projectLedgerWatermark?: { findUnique?: unknown };
  },
  projectIds: readonly string[]
): Promise<boolean> {
  if (
    !projectIds.length ||
    typeof prisma?.projectLedgerWatermark?.findUnique !== "function" ||
    typeof prisma.$executeRaw !== "function"
  ) {
    return false;
  }
  const uniqueIds = [...new Set(projectIds)].sort();
  try {
    await prisma.$executeRaw(Prisma.sql`
      UPDATE public."ProjectLedgerWatermark" w
      SET
        "version" = w."version" + 1,
        "nextBoundaryAt" = NULLIF(
          LEAST(
            COALESCE(
              (
                SELECT MIN(f."occurredAt")
                FROM public."OperatingFact" f
                WHERE f."projectId" = w."projectId"
                  AND f."occurredAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
              ),
              'infinity'::TIMESTAMP(3)
            ),
            COALESCE(
              (
                SELECT MIN(a."effectiveFrom")
                FROM public."ProjectAffiliateAssignment" a
                WHERE a."projectId" = w."projectId"
                  AND a."effectiveFrom" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
              ),
              'infinity'::TIMESTAMP(3)
            ),
            COALESCE(
              (
                SELECT MIN(a."endedAt")
                FROM public."ProjectAffiliateAssignment" a
                WHERE a."projectId" = w."projectId"
                  AND a."endedAt" IS NOT NULL
                  AND a."endedAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
              ),
              'infinity'::TIMESTAMP(3)
            ),
            COALESCE(
              (
                SELECT MIN(op."paidAt")
                FROM public."RegisteredOperationalPayment" op
                WHERE op."projectId" = w."projectId"
                  AND op."paidAt" > (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
              ),
              'infinity'::TIMESTAMP(3)
            )
          ),
          'infinity'::TIMESTAMP(3)
        ),
        "updatedAt" = CURRENT_TIMESTAMP
      WHERE w."projectId" IN (${Prisma.join(uniqueIds)})
        AND w."nextBoundaryAt" IS NOT NULL
        AND w."nextBoundaryAt" <= (CURRENT_TIMESTAMP AT TIME ZONE 'UTC')::TIMESTAMP(3)
    `);
    return true;
  } catch (error) {
    logger.warn(
      `跳过推进已过期经营投影水位边界（projects=${uniqueIds.join(",")}）：${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return false;
  }
}
