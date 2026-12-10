#!/usr/bin/env node

import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { createGunzip, createGzip } from "node:zlib";
import { pathToFileURL } from "node:url";
import {
  loadBackupEnvFile,
  uploadAndVerify,
  validateCosConfig,
  validateObjectKey
} from "./cos-backup-transfer.mjs";

const DEFAULT_BATCH_SIZE = 1000;
const MIN_BATCH_SIZE = 100;
const MAX_BATCH_SIZE = 10_000;
const DEFAULT_COS_PREFIX = "cold-archives";
const MANIFEST_SCHEMA_VERSION = "jiangkong-cold-archive-manifest/v1";

/**
 * Strictly frozen allowlist of operational tables eligible for cold archival.
 * Active business, financial, contract, settlement, payment, ledger, approval,
 * and archive tables are NEVER permitted here.
 */
export const ALLOWED_ARCHIVAL_POLICIES = Object.freeze({
  RefreshToken: Object.freeze({
    tableName: "RefreshToken",
    timeColumn: "expiresAt",
    defaultRetentionDays: 30,
    minRetentionDays: 7,
    defaultPruneOnApply: true,
    requiresExplicitPruneFlag: false,
    description: "已过期认证刷新令牌（仅处理 expiresAt 早于保留期的记录）"
  }),
  DutyNotificationOutbox: Object.freeze({
    tableName: "DutyNotificationOutbox",
    timeColumn: "updatedAt",
    defaultRetentionDays: 90,
    minRetentionDays: 30,
    defaultPruneOnApply: true,
    requiresExplicitPruneFlag: false,
    description: "终态待办通知出件箱记录（仅处理 dispatched / dead 终态记录）"
  }),
  AuditLog: Object.freeze({
    tableName: "AuditLog",
    timeColumn: "createdAt",
    defaultRetentionDays: 365,
    minRetentionDays: 365,
    defaultPruneOnApply: false,
    requiresExplicitPruneFlag: true,
    description: "冷审计日志加密快照（默认仅归档不删库，永久排除不可变财务审计行）"
  })
});

export const ALLOWED_TABLE_NAMES = Object.freeze(Object.keys(ALLOWED_ARCHIVAL_POLICIES));

function normalizePrefix(prefix) {
  const cleaned = String(prefix ?? DEFAULT_COS_PREFIX).replace(/^\/+|\/+$/gu, "");
  if (!cleaned) {
    throw new Error("COS archive prefix must not be empty");
  }
  validateObjectKey(`${cleaned}/probe.json`);
  return cleaned;
}

export function validateTableSelection(tables) {
  const list = tables && tables.length > 0 ? tables : [...ALLOWED_TABLE_NAMES];
  const unique = [];
  const seen = new Set();
  for (const name of list) {
    if (typeof name !== "string" || !Object.hasOwn(ALLOWED_ARCHIVAL_POLICIES, name)) {
      throw new Error(
        `Table "${String(name)}" is not in the cold-archival allowlist (${ALLOWED_TABLE_NAMES.join(", ")}); active business/financial tables are strictly prohibited`
      );
    }
    if (!seen.has(name)) {
      seen.add(name);
      unique.push(name);
    }
  }
  return unique;
}

export function resolveRetentionCutoff(policy, overrideDays, nowDate) {
  const days =
    overrideDays === undefined || overrideDays === null
      ? policy.defaultRetentionDays
      : Number(overrideDays);
  if (!Number.isInteger(days) || days < policy.minRetentionDays) {
    throw new Error(
      `Invalid retention days (${String(overrideDays)}) for ${policy.tableName}: minimum allowed is ${policy.minRetentionDays} days`
    );
  }
  const cutoff = new Date(nowDate.getTime() - days * 24 * 60 * 60 * 1000);
  if (!Number.isFinite(cutoff.getTime())) {
    throw new Error(`Failed to compute retention cutoff for ${policy.tableName}`);
  }
  return { retentionDays: days, cutoff };
}

function serializeNdjsonRecord(row) {
  return JSON.stringify(row, (_key, value) => {
    if (typeof value === "bigint") return value.toString();
    if (value instanceof Date) return value.toISOString();
    return value;
  });
}

async function computeFileSha256(filePath) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(filePath)) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function verifyLocalGzipNdjson(filePath, expectedRowCount) {
  const info = await stat(filePath);
  if (!info.isFile() || info.size <= 0) {
    throw new Error("Local archive file is missing or empty");
  }
  const sha256 = await computeFileSha256(filePath);
  const gunzip = createGunzip();
  const source = createReadStream(filePath);
  source.on("error", (error) => {
    gunzip.destroy(error);
  });
  source.pipe(gunzip);

  let verifiedLines = 0;
  const rl = createInterface({ input: gunzip, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (line.length === 0) continue;
      JSON.parse(line);
      verifiedLines += 1;
    }
  } finally {
    rl.close();
    source.destroy();
    gunzip.destroy();
  }

  if (verifiedLines !== expectedRowCount) {
    throw new Error(
      `Local archive row-count verification failed: expected ${expectedRowCount} rows, read back ${verifiedLines}`
    );
  }
  return { sizeBytes: info.size, sha256, verifiedLines };
}

function waitForGzipDrain(gzip, output) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      gzip.off("drain", onDrain);
      gzip.off("error", onError);
      gzip.off("close", onClose);
      output.off("error", onError);
      output.off("close", onClose);
    };
    const onDrain = () => {
      cleanup();
      resolve();
    };
    const onError = (error) => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error("Archive write stream closed unexpectedly while awaiting drain"));
    };
    gzip.once("drain", onDrain);
    gzip.once("error", onError);
    gzip.once("close", onClose);
    output.once("error", onError);
    output.once("close", onClose);
  });
}

async function writeCompressedNdjsonArchive({
  filePath,
  tableName,
  cutoff,
  batchSize,
  db
}) {
  const gzip = createGzip({ level: 6 });
  const output = createWriteStream(filePath, { flags: "wx", mode: 0o600 });
  const streamFinished = new Promise((resolve, reject) => {
    output.once("finish", resolve);
    output.once("error", reject);
    gzip.once("error", reject);
  });
  gzip.pipe(output);

  let afterTimestamp = null;
  let afterId = null;
  let rowCount = 0;
  let minTimestamp = null;
  let maxTimestamp = null;
  let firstId = null;
  let lastId = null;
  const archivedIds = [];
  const policy = ALLOWED_ARCHIVAL_POLICIES[tableName];

  try {
    for (;;) {
      const batch = await db.fetchColdBatch({
        tableName,
        cutoff,
        afterTimestamp,
        afterId,
        limit: batchSize
      });
      if (!Array.isArray(batch) || batch.length === 0) break;

      for (const row of batch) {
        if (!row || typeof row.id !== "string" || !row.id) {
          throw new Error(`Cold archival row in ${tableName} is missing a valid string id`);
        }
        const rawTs = row[policy.timeColumn];
        const tsDate = rawTs instanceof Date ? rawTs : new Date(String(rawTs ?? ""));
        if (!Number.isFinite(tsDate.getTime()) || tsDate.getTime() >= cutoff.getTime()) {
          throw new Error(
            `Cold archival safety check rejected ${tableName} row ${row.id}: ${policy.timeColumn} is not strictly older than cutoff ${cutoff.toISOString()}`
          );
        }
        if (tableName === "DutyNotificationOutbox" && row.status !== "dispatched" && row.status !== "dead") {
          throw new Error(
            `Cold archival safety check rejected non-terminal DutyNotificationOutbox row ${row.id} (status=${String(row.status)})`
          );
        }

        const line = `${serializeNdjsonRecord(row)}\n`;
        if (!gzip.write(line, "utf8")) {
          await waitForGzipDrain(gzip, output);
        }

        const tsIso = tsDate.toISOString();
        if (minTimestamp === null || tsIso < minTimestamp) minTimestamp = tsIso;
        if (maxTimestamp === null || tsIso > maxTimestamp) maxTimestamp = tsIso;
        if (firstId === null) firstId = row.id;
        lastId = row.id;
        archivedIds.push(row.id);
        rowCount += 1;
        afterTimestamp = tsDate;
        afterId = row.id;
      }

      if (batch.length < batchSize) break;
    }

    gzip.end();
    await streamFinished;
  } catch (error) {
    gzip.destroy();
    output.destroy();
    throw error;
  }

  return {
    rowCount,
    archivedIds,
    minTimestamp,
    maxTimestamp,
    firstId,
    lastId
  };
}

function formatUtcStamp(date) {
  return date.toISOString().replace(/[-:]/gu, "").replace(/\.\d{3}Z$/u, "Z");
}

/**
 * Executes the cold-archival & retention pipeline.
 * Defaults strictly to `mode: "dry-run"` (zero writes, zero COS uploads, zero deletes).
 */
export async function runColdArchival({
  mode = "dry-run",
  tables = [...ALLOWED_TABLE_NAMES],
  retentionOverrides = {},
  batchSize = DEFAULT_BATCH_SIZE,
  allowAuditPrune = false,
  cosPrefix = DEFAULT_COS_PREFIX,
  cosConfig = null,
  db,
  uploadFn = uploadAndVerify,
  now = new Date()
}) {
  if (mode !== "dry-run" && mode !== "apply") {
    throw new Error(`Unsupported archival mode "${String(mode)}"; expected "dry-run" or "apply"`);
  }
  const normalizedBatchSize = Number(batchSize);
  if (
    !Number.isInteger(normalizedBatchSize) ||
    normalizedBatchSize < MIN_BATCH_SIZE ||
    normalizedBatchSize > MAX_BATCH_SIZE
  ) {
    throw new Error(
      `Invalid batchSize (${String(batchSize)}); must be an integer between ${MIN_BATCH_SIZE} and ${MAX_BATCH_SIZE}`
    );
  }
  if (!db || typeof db.countColdCandidates !== "function") {
    throw new Error("Cold archival database adapter is missing required methods");
  }
  const selectedTables = validateTableSelection(tables);
  const safePrefix = normalizePrefix(cosPrefix);
  const validatedCosConfig = mode === "apply" ? validateCosConfig(cosConfig) : null;
  const runStamp = formatUtcStamp(now);
  const datePartition = now.toISOString().slice(0, 10);

  const results = [];
  const tempRoot =
    mode === "apply" ? await mkdtemp(join(tmpdir(), "jiangkong-cold-archive-")) : null;

  try {
    for (const tableName of selectedTables) {
      const policy = ALLOWED_ARCHIVAL_POLICIES[tableName];
      const { retentionDays, cutoff } = resolveRetentionCutoff(
        policy,
        retentionOverrides[tableName],
        now
      );
      const pruneRequested =
        mode === "apply" &&
        (policy.requiresExplicitPruneFlag ? Boolean(allowAuditPrune) : policy.defaultPruneOnApply);

      // Always count full cold snapshot candidates (including immutable AuditLog rows)
      // so cold AuditLog snapshots are NEVER skipped when 0 prunable rows exist.
      const candidateCount = Number(
        await db.countColdCandidates({
          tableName,
          cutoff,
          excludeProtectedAuditRows: false
        })
      );
      const prunableCandidateCount =
        tableName === "AuditLog" && allowAuditPrune
          ? Number(
              await db.countColdCandidates({
                tableName,
                cutoff,
                excludeProtectedAuditRows: true
              })
            )
          : candidateCount;
      const shouldPrune =
        pruneRequested && (tableName !== "AuditLog" || prunableCandidateCount > 0);

      const archiveObjectKey = validateObjectKey(
        `${safePrefix}/${tableName}/${datePartition}/${tableName}-${runStamp}.ndjson.gz`
      );
      const manifestObjectKey = validateObjectKey(
        `${safePrefix}/${tableName}/${datePartition}/${tableName}-${runStamp}.manifest.json`
      );

      if (mode === "dry-run") {
        results.push({
          tableName,
          mode: "dry-run",
          retentionDays,
          cutoffIso: cutoff.toISOString(),
          candidateCount,
          ...(tableName === "AuditLog" && allowAuditPrune
            ? { prunableCandidateCount }
            : {}),
          plannedArchiveObjectKey: archiveObjectKey,
          plannedManifestObjectKey: manifestObjectKey,
          prunePlanned:
            (policy.requiresExplicitPruneFlag
              ? Boolean(allowAuditPrune)
              : policy.defaultPruneOnApply) &&
            (tableName !== "AuditLog" || prunableCandidateCount > 0),
          archivedRows: 0,
          prunedRows: 0,
          status: candidateCount === 0 ? "dry_run_empty" : "dry_run_candidates_found"
        });
        continue;
      }

      if (candidateCount === 0) {
        results.push({
          tableName,
          mode: "apply",
          retentionDays,
          cutoffIso: cutoff.toISOString(),
          candidateCount: 0,
          archiveObjectKey: null,
          manifestObjectKey: null,
          archivedRows: 0,
          prunedRows: 0,
          status: "skipped_empty"
        });
        continue;
      }

      const localArchivePath = join(tempRoot, `${tableName}-${runStamp}.ndjson.gz`);
      const localManifestPath = join(tempRoot, `${tableName}-${runStamp}.manifest.json`);

      const exported = await writeCompressedNdjsonArchive({
        filePath: localArchivePath,
        tableName,
        cutoff,
        batchSize: normalizedBatchSize,
        db
      });

      if (exported.rowCount === 0) {
        results.push({
          tableName,
          mode: "apply",
          retentionDays,
          cutoffIso: cutoff.toISOString(),
          candidateCount,
          archiveObjectKey: null,
          manifestObjectKey: null,
          archivedRows: 0,
          prunedRows: 0,
          status: "skipped_empty"
        });
        continue;
      }

      // Local readback verification (gunzip + JSON parse + exact row count + SHA-256)
      const localVerified = await verifyLocalGzipNdjson(localArchivePath, exported.rowCount);

      // Remote encrypted COS upload + HEAD + full GET SHA-256 verification (fail-closed!)
      const remoteArchive = await uploadFn({
        config: validatedCosConfig,
        file: localArchivePath,
        objectKey: archiveObjectKey,
        expectedSha256: localVerified.sha256
      });
      if (
        !remoteArchive ||
        remoteArchive.sha256 !== localVerified.sha256 ||
        remoteArchive.size !== localVerified.sizeBytes
      ) {
        throw new Error(
          `Fail-closed: remote COS archive verification mismatch for ${tableName}; aborting before any prune`
        );
      }

      const manifest = {
        schema: MANIFEST_SCHEMA_VERSION,
        tableName,
        createdAt: now.toISOString(),
        retentionDays,
        cutoffIso: cutoff.toISOString(),
        rowCount: exported.rowCount,
        verifiedLineCount: localVerified.verifiedLines,
        minTimestamp: exported.minTimestamp,
        maxTimestamp: exported.maxTimestamp,
        firstId: exported.firstId,
        lastId: exported.lastId,
        archiveObjectKey,
        archiveSizeBytes: localVerified.sizeBytes,
        archiveSha256: localVerified.sha256,
        encryption: "AES256",
        pruneExecuted: shouldPrune
      };
      const manifestText = `${JSON.stringify(manifest, null, 2)}\n`;
      await writeFile(localManifestPath, manifestText, { mode: 0o600 });
      const manifestSha256 = createHash("sha256").update(manifestText, "utf8").digest("hex");

      const remoteManifest = await uploadFn({
        config: validatedCosConfig,
        file: localManifestPath,
        objectKey: manifestObjectKey,
        expectedSha256: manifestSha256
      });
      if (!remoteManifest || remoteManifest.sha256 !== manifestSha256) {
        throw new Error(
          `Fail-closed: remote COS manifest verification mismatch for ${tableName}; aborting before any prune`
        );
      }

      let prunedRows = 0;
      if (shouldPrune) {
        if (typeof db.pruneArchivedIds !== "function") {
          throw new Error(`Cold archival database adapter does not implement pruneArchivedIds`);
        }
        for (let offset = 0; offset < exported.archivedIds.length; offset += normalizedBatchSize) {
          const idBatch = exported.archivedIds.slice(offset, offset + normalizedBatchSize);
          const deleted = await db.pruneArchivedIds({
            tableName,
            cutoff,
            ids: idBatch
          });
          prunedRows += Number(deleted ?? 0);
        }
      }

      results.push({
        tableName,
        mode: "apply",
        retentionDays,
        cutoffIso: cutoff.toISOString(),
        candidateCount,
        archiveObjectKey,
        archiveSha256: localVerified.sha256,
        archiveSizeBytes: localVerified.sizeBytes,
        manifestObjectKey,
        manifestSha256,
        archivedRows: exported.rowCount,
        prunedRows,
        status: shouldPrune ? "archived_and_pruned" : "archived_snapshot_only"
      });
    }

    return {
      schema: MANIFEST_SCHEMA_VERSION,
      mode,
      executedAt: now.toISOString(),
      tables: results
    };
  } finally {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

/**
 * Builds the parameterized PostgreSQL SQL for the 3 allowlisted operational tables.
 * All timestamp bounds explicitly convert UTC ISO strings via
 * `($n::timestamptz AT TIME ZONE 'UTC')::TIMESTAMP(3)` so session TimeZone (e.g.
 * `Asia/Shanghai`) never shifts retention cutoffs against Prisma TIMESTAMP(3) columns.
 * NEVER touches active business/financial tables and preserves AuditLog immutability triggers.
 */
export function buildColdArchivalSql(tableName) {
  if (!Object.hasOwn(ALLOWED_ARCHIVAL_POLICIES, tableName)) {
    throw new Error(`Unsupported archival table: ${String(tableName)}`);
  }
  const cutoffExpr = `($1::timestamptz AT TIME ZONE 'UTC')::TIMESTAMP(3)`;
  const cursorExpr = `($2::timestamptz AT TIME ZONE 'UTC')::TIMESTAMP(3)`;
  const pruneCutoffExpr = `($2::timestamptz AT TIME ZONE 'UTC')::TIMESTAMP(3)`;

  if (tableName === "RefreshToken") {
    return {
      countSql: `SELECT COUNT(*)::bigint AS count FROM public."RefreshToken" WHERE "expiresAt" < ${cutoffExpr}`,
      fetchSql: `
        SELECT "id", "userId", "tokenHash", "expiresAt", "revokedAt", "createdAt"
        FROM public."RefreshToken"
        WHERE "expiresAt" < ${cutoffExpr}
          AND ($2::text IS NULL OR ("expiresAt", "id") > (${cursorExpr}, $3::text))
        ORDER BY "expiresAt" ASC, "id" ASC
        LIMIT $4::int
      `,
      pruneSql: `
        DELETE FROM public."RefreshToken"
        WHERE "id" = ANY($1::text[])
          AND "expiresAt" < ${pruneCutoffExpr}
      `
    };
  }
  if (tableName === "DutyNotificationOutbox") {
    return {
      countSql: `
        SELECT COUNT(*)::bigint AS count
        FROM public."DutyNotificationOutbox"
        WHERE "status" IN ('dispatched', 'dead')
          AND "updatedAt" < ${cutoffExpr}
      `,
      fetchSql: `
        SELECT "id", "dedupeKey", "noticeKind", "sourceTable", "sourceIntentId", "businessId",
               "status", "attempts", "nextAttemptAt", "lockedAt", "dispatchedAt", "lastError",
               "createdAt", "updatedAt"
        FROM public."DutyNotificationOutbox"
        WHERE "status" IN ('dispatched', 'dead')
          AND "updatedAt" < ${cutoffExpr}
          AND ($2::text IS NULL OR ("updatedAt", "id") > (${cursorExpr}, $3::text))
        ORDER BY "updatedAt" ASC, "id" ASC
        LIMIT $4::int
      `,
      pruneSql: `
        DELETE FROM public."DutyNotificationOutbox"
        WHERE "id" = ANY($1::text[])
          AND "status" IN ('dispatched', 'dead')
          AND "updatedAt" < ${pruneCutoffExpr}
      `
    };
  }
  // AuditLog: immutable financial audit actions are permanently excluded from any optional prune.
  const auditImmutableExclusion = `
    NOT (
      "businessType" = 'project_expense_request'
      AND "action" IN ('project_expense.finance.record', 'project_expense.receipt.confirm')
    )
    AND "action" <> 'queued'
  `;
  return {
    countSql: `SELECT COUNT(*)::bigint AS count FROM public."AuditLog" WHERE "createdAt" < ${cutoffExpr}`,
    countPrunableSql: `
      SELECT COUNT(*)::bigint AS count
      FROM public."AuditLog"
      WHERE "createdAt" < ${cutoffExpr}
        AND ${auditImmutableExclusion}
    `,
    fetchSql: `
      SELECT "id", "actorUserId", "action", "businessType", "businessId",
             "ipAddress", "userAgent", "metadata", "createdAt"
      FROM public."AuditLog"
      WHERE "createdAt" < ${cutoffExpr}
        AND ($2::text IS NULL OR ("createdAt", "id") > (${cursorExpr}, $3::text))
      ORDER BY "createdAt" ASC, "id" ASC
      LIMIT $4::int
    `,
    pruneSql: `
      DELETE FROM public."AuditLog"
      WHERE "id" = ANY($1::text[])
        AND "createdAt" < ${pruneCutoffExpr}
        AND ${auditImmutableExclusion}
    `
  };
}

/**
 * Resolves `@prisma/client` from `services/api` (the repo's standard PostgreSQL driver,
 * speaking UTC TIMESTAMP(3) natively without requiring `pg`).
 */
export function resolvePrismaClientModule() {
  const apiPkgUrl = new URL("../../services/api/package.json", import.meta.url);
  const apiRequire = createRequire(apiPkgUrl);
  const mod = apiRequire("@prisma/client");
  if (!mod || typeof mod.PrismaClient !== "function") {
    throw new Error("Resolved @prisma/client module does not export PrismaClient");
  }
  return mod;
}

export async function createPostgresAdapter(databaseUrl, { PrismaClientClass } = {}) {
  if (!databaseUrl) {
    throw new Error("DATABASE_URL or --database-url is required");
  }
  const ClientCtor = PrismaClientClass ?? resolvePrismaClientModule().PrismaClient;
  const prisma = new ClientCtor({
    datasources: { db: { url: databaseUrl } }
  });
  await prisma.$connect();
  return {
    async countColdCandidates({ tableName, cutoff, excludeProtectedAuditRows }) {
      const sqlSet = buildColdArchivalSql(tableName);
      const sql =
        tableName === "AuditLog" && excludeProtectedAuditRows && sqlSet.countPrunableSql
          ? sqlSet.countPrunableSql
          : sqlSet.countSql;
      const rows = await prisma.$queryRawUnsafe(sql, cutoff.toISOString());
      return Number(rows[0]?.count ?? 0);
    },
    async fetchColdBatch({ tableName, cutoff, afterTimestamp, afterId, limit }) {
      const sqlSet = buildColdArchivalSql(tableName);
      const afterIso =
        afterTimestamp instanceof Date
          ? afterTimestamp.toISOString()
          : afterTimestamp
            ? new Date(String(afterTimestamp)).toISOString()
            : null;
      const rows = await prisma.$queryRawUnsafe(
        sqlSet.fetchSql,
        cutoff.toISOString(),
        afterIso,
        afterId ?? null,
        limit
      );
      return Array.isArray(rows) ? rows : [];
    },
    async pruneArchivedIds({ tableName, cutoff, ids }) {
      if (!ids.length) return 0;
      const sqlSet = buildColdArchivalSql(tableName);
      const deleted = await prisma.$executeRawUnsafe(
        sqlSet.pruneSql,
        ids,
        cutoff.toISOString()
      );
      return Number(deleted ?? 0);
    },
    async close() {
      await prisma.$disconnect();
    }
  };
}

export function parseCliArguments(argv) {
  let mode = "dry-run";
  let explicitDryRun = false;
  let explicitApply = false;
  let tables = [];
  const retentionOverrides = {};
  let batchSize = DEFAULT_BATCH_SIZE;
  let allowAuditPrune = false;
  let cosPrefix = DEFAULT_COS_PREFIX;
  let envFile = null;
  let databaseUrl = null;

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--dry-run") {
      explicitDryRun = true;
      mode = "dry-run";
      continue;
    }
    if (arg === "--apply") {
      explicitApply = true;
      mode = "apply";
      continue;
    }
    if (arg === "--allow-audit-prune") {
      allowAuditPrune = true;
      continue;
    }
    const next = argv[index + 1];
    if (!arg.startsWith("--") || next === undefined) {
      throw new Error(`Invalid CLI argument: ${String(arg)}`);
    }
    index += 1;
    switch (arg) {
      case "--tables":
        tables = next
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);
        break;
      case "--refresh-token-days":
        retentionOverrides.RefreshToken = Number(next);
        break;
      case "--outbox-days":
        retentionOverrides.DutyNotificationOutbox = Number(next);
        break;
      case "--audit-log-days":
        retentionOverrides.AuditLog = Number(next);
        break;
      case "--batch-size":
        batchSize = Number(next);
        break;
      case "--cos-prefix":
        cosPrefix = next;
        break;
      case "--env-file":
        envFile = next;
        break;
      case "--database-url":
        databaseUrl = next;
        break;
      default:
        throw new Error(`Unsupported CLI argument: ${arg}`);
    }
  }

  if (explicitDryRun && explicitApply) {
    throw new Error("Cannot pass both --dry-run and --apply");
  }

  return {
    mode,
    tables: tables.length > 0 ? tables : [...ALLOWED_TABLE_NAMES],
    retentionOverrides,
    batchSize,
    allowAuditPrune,
    cosPrefix,
    envFile,
    databaseUrl
  };
}

async function main() {
  const args = parseCliArguments(process.argv.slice(2));
  const fileEnv = args.envFile ? await loadBackupEnvFile(args.envFile) : {};
  const environment = { ...process.env, ...fileEnv };
  const cosConfig =
    args.mode === "apply"
      ? validateCosConfig({
          bucket: environment.DB_BACKUP_COS_BUCKET,
          region: environment.DB_BACKUP_COS_REGION,
          secretId: environment.DB_BACKUP_COS_SECRET_ID,
          secretKey: environment.DB_BACKUP_COS_SECRET_KEY
        })
      : null;

  const db = await createPostgresAdapter(args.databaseUrl ?? environment.DATABASE_URL);
  try {
    const report = await runColdArchival({
      mode: args.mode,
      tables: args.tables,
      retentionOverrides: args.retentionOverrides,
      batchSize: args.batchSize,
      allowAuditPrune: args.allowAuditPrune,
      cosPrefix: args.cosPrefix,
      cosConfig,
      db
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } finally {
    await db.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(
      `Cold archival failed: ${error instanceof Error ? error.message : "unknown error"}\n`
    );
    process.exitCode = 1;
  });
}
