import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { gunzipSync } from "node:zlib";
import {
  ALLOWED_TABLE_NAMES,
  buildColdArchivalSql,
  createPostgresAdapter,
  parseCliArguments,
  resolvePrismaClientModule,
  runColdArchival,
  validateTableSelection
} from "./archive-cold-records-to-cos.mjs";

const VALID_COS_CONFIG = {
  bucket: "jiangkong-backup-1250000000",
  region: "ap-chengdu",
  secretId: "a".repeat(20),
  secretKey: "b".repeat(20)
};

const NOW = new Date("2026-12-10T00:00:00.000Z");

function makeMockDb(datasets) {
  const pruned = {
    RefreshToken: [],
    DutyNotificationOutbox: [],
    AuditLog: []
  };
  let countCalls = 0;
  let fetchCalls = 0;
  let pruneCalls = 0;

  return {
    pruned,
    stats: () => ({ countCalls, fetchCalls, pruneCalls }),
    async countColdCandidates({ tableName }) {
      countCalls += 1;
      return (datasets[tableName] ?? []).length;
    },
    async fetchColdBatch({ tableName, afterId, limit }) {
      fetchCalls += 1;
      const rows = datasets[tableName] ?? [];
      const startIndex = afterId ? rows.findIndex((row) => row.id === afterId) + 1 : 0;
      return rows.slice(startIndex, startIndex + limit);
    },
    async pruneArchivedIds({ tableName, ids }) {
      pruneCalls += 1;
      pruned[tableName].push(...ids);
      return ids.length;
    }
  };
}

test("parseCliArguments defaults strictly to --dry-run and rejects conflicting flags", () => {
  const defaults = parseCliArguments([]);
  assert.equal(defaults.mode, "dry-run");
  assert.deepEqual(defaults.tables, [...ALLOWED_TABLE_NAMES]);
  assert.equal(defaults.allowAuditPrune, false);

  assert.throws(() => parseCliArguments(["--dry-run", "--apply"]), /Cannot pass both/);
  assert.throws(() => parseCliArguments(["--unknown-flag", "1"]), /Unsupported CLI argument/);
});

test("validateTableSelection rejects active business and financial tables (fail-closed)", () => {
  for (const forbidden of [
    "OperatingFact",
    "OperatingImpactEntry",
    "Contract",
    "ContractVersion",
    "Settlement",
    "PaymentRequest",
    "PaymentExecution",
    "ExpenseClaim",
    "Project",
    "FileObject"
  ]) {
    assert.throws(
      () => validateTableSelection([forbidden]),
      /not in the cold-archival allowlist/
    );
  }
  assert.deepEqual(validateTableSelection(["RefreshToken", "AuditLog"]), [
    "RefreshToken",
    "AuditLog"
  ]);
});

test("runColdArchival defaults to --dry-run with zero COS uploads and zero deletes", async () => {
  const db = makeMockDb({
    RefreshToken: [
      { id: "rt-1", userId: "u-1", expiresAt: "2026-10-01T00:00:00.000Z" }
    ],
    DutyNotificationOutbox: [
      { id: "ob-1", status: "dispatched", updatedAt: "2026-08-01T00:00:00.000Z" }
    ],
    AuditLog: [
      { id: "al-1", action: "auth.login", createdAt: "2025-01-01T00:00:00.000Z" }
    ]
  });
  let uploadCalls = 0;

  const report = await runColdArchival({
    db,
    now: NOW,
    uploadFn: async () => {
      uploadCalls += 1;
      throw new Error("upload must never run in dry-run");
    }
  });

  assert.equal(report.mode, "dry-run");
  assert.equal(uploadCalls, 0);
  assert.equal(db.stats().pruneCalls, 0);
  assert.equal(db.stats().fetchCalls, 0);
  assert.equal(report.tables.length, 3);
  assert.equal(report.tables[0].candidateCount, 1);
  assert.equal(report.tables[0].prunePlanned, true);
  assert.equal(report.tables[2].tableName, "AuditLog");
  assert.equal(report.tables[2].prunePlanned, false);
});

test("runColdArchival --apply verifies local gzip NDJSON + SHA-256 + remote COS upload before pruning RefreshToken/Outbox, and keeps AuditLog snapshot-only by default", async () => {
  const db = makeMockDb({
    RefreshToken: [
      { id: "rt-1", userId: "u-1", expiresAt: "2026-10-01T00:00:00.000Z" },
      { id: "rt-2", userId: "u-2", expiresAt: "2026-10-02T00:00:00.000Z" }
    ],
    DutyNotificationOutbox: [
      { id: "ob-1", status: "dispatched", updatedAt: "2026-08-01T00:00:00.000Z" },
      { id: "ob-2", status: "dead", updatedAt: "2026-08-02T00:00:00.000Z" }
    ],
    AuditLog: [
      { id: "al-1", action: "auth.login", createdAt: "2025-06-01T00:00:00.000Z" }
    ]
  });

  const uploaded = [];
  const uploadFn = async ({ file, objectKey, expectedSha256 }) => {
    const content = await readFile(file);
    const actualSha = createHash("sha256").update(content).digest("hex");
    assert.equal(actualSha, expectedSha256);
    uploaded.push({ objectKey, size: content.length, sha256: actualSha, content });
    return { objectKey, size: content.length, sha256: actualSha };
  };

  const report = await runColdArchival({
    mode: "apply",
    cosConfig: VALID_COS_CONFIG,
    db,
    uploadFn,
    now: NOW,
    batchSize: 100
  });

  // 3 tables x (1 archive .ndjson.gz + 1 manifest .manifest.json) = 6 verified COS uploads
  assert.equal(uploaded.length, 6);

  // Verify the RefreshToken gzip archive decompresses back to the exact 2 JSON records
  const rtArchive = uploaded.find((item) => item.objectKey.includes("RefreshToken") && item.objectKey.endsWith(".ndjson.gz"));
  assert.ok(rtArchive);
  const decompressedLines = gunzipSync(rtArchive.content)
    .toString("utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    decompressedLines.map((row) => row.id),
    ["rt-1", "rt-2"]
  );

  // RefreshToken and DutyNotificationOutbox pruned ONLY exact archived IDs; AuditLog was NOT pruned!
  assert.deepEqual(db.pruned.RefreshToken, ["rt-1", "rt-2"]);
  assert.deepEqual(db.pruned.DutyNotificationOutbox, ["ob-1", "ob-2"]);
  assert.deepEqual(db.pruned.AuditLog, []);

  const auditResult = report.tables.find((item) => item.tableName === "AuditLog");
  assert.equal(auditResult.status, "archived_snapshot_only");
  assert.equal(auditResult.archivedRows, 1);
  assert.equal(auditResult.prunedRows, 0);
});

test("runColdArchival fails closed with ZERO database deletes if COS upload or remote SHA-256 verification fails", async () => {
  const db = makeMockDb({
    RefreshToken: [
      { id: "rt-1", userId: "u-1", expiresAt: "2026-10-01T00:00:00.000Z" }
    ]
  });

  // Case 1: COS transport error
  await assert.rejects(
    () =>
      runColdArchival({
        mode: "apply",
        tables: ["RefreshToken"],
        cosConfig: VALID_COS_CONFIG,
        db,
        now: NOW,
        uploadFn: async () => {
          throw new Error("COS PUT failed with status 503");
        }
      }),
    /COS PUT failed/
  );
  assert.equal(db.stats().pruneCalls, 0);

  // Case 2: Remote SHA-256 mismatch
  await assert.rejects(
    () =>
      runColdArchival({
        mode: "apply",
        tables: ["RefreshToken"],
        cosConfig: VALID_COS_CONFIG,
        db,
        now: NOW,
        uploadFn: async ({ objectKey }) => ({
          objectKey,
          size: 123,
          sha256: "0".repeat(64)
        })
      }),
    /Fail-closed: remote COS archive verification mismatch/
  );
  assert.equal(db.stats().pruneCalls, 0);
});

test("runColdArchival enforces retention minimums and rejects unexpired RefreshToken or active Outbox rows", async () => {
  // Reject retention shorter than minimum policy
  await assert.rejects(
    () =>
      runColdArchival({
        mode: "dry-run",
        tables: ["AuditLog"],
        retentionOverrides: { AuditLog: 30 },
        db: makeMockDb({}),
        now: NOW
      }),
    /minimum allowed is 365 days/
  );

  // Reject if DB unexpectedly returns an unexpired RefreshToken row
  const badTokenDb = makeMockDb({
    RefreshToken: [
      { id: "rt-active", userId: "u-1", expiresAt: "2027-01-01T00:00:00.000Z" }
    ]
  });
  await assert.rejects(
    () =>
      runColdArchival({
        mode: "apply",
        tables: ["RefreshToken"],
        cosConfig: VALID_COS_CONFIG,
        db: badTokenDb,
        now: NOW,
        uploadFn: async () => {
          throw new Error("must fail before upload");
        }
      }),
    /not strictly older than cutoff/
  );
  assert.equal(badTokenDb.stats().pruneCalls, 0);

  // Reject if DB unexpectedly returns a pending DutyNotificationOutbox row
  const badOutboxDb = makeMockDb({
    DutyNotificationOutbox: [
      { id: "ob-pending", status: "pending", updatedAt: "2026-01-01T00:00:00.000Z" }
    ]
  });
  await assert.rejects(
    () =>
      runColdArchival({
        mode: "apply",
        tables: ["DutyNotificationOutbox"],
        cosConfig: VALID_COS_CONFIG,
        db: badOutboxDb,
        now: NOW,
        uploadFn: async () => {
          throw new Error("must fail before upload");
        }
      }),
    /non-terminal DutyNotificationOutbox/
  );
  assert.equal(badOutboxDb.stats().pruneCalls, 0);
});

test("buildColdArchivalSql uses UTC-safe TIMESTAMP(3) bounds and permanently excludes immutable financial audit rows", () => {
  const auditSql = buildColdArchivalSql("AuditLog");
  assert.match(auditSql.pruneSql, /project_expense\.finance\.record/);
  assert.match(auditSql.pruneSql, /project_expense\.receipt\.confirm/);
  assert.match(auditSql.pruneSql, /"action" <> 'queued'/);
  assert.match(auditSql.countSql, /AT TIME ZONE 'UTC'/);
  assert.match(auditSql.fetchSql, /AT TIME ZONE 'UTC'/);
  assert.match(auditSql.pruneSql, /AT TIME ZONE 'UTC'/);

  const outboxSql = buildColdArchivalSql("DutyNotificationOutbox");
  assert.match(outboxSql.pruneSql, /"status" IN \('dispatched', 'dead'\)/);
  assert.match(outboxSql.countSql, /AT TIME ZONE 'UTC'/);

  const tokenSql = buildColdArchivalSql("RefreshToken");
  assert.match(tokenSql.pruneSql, /"expiresAt" < \(\$2::timestamptz AT TIME ZONE 'UTC'\)::TIMESTAMP\(3\)/);
});

test("resolvePrismaClientModule resolves the real @prisma/client from services/api without requiring pg", async () => {
  const mod = resolvePrismaClientModule();
  assert.equal(typeof mod.PrismaClient, "function");

  const calls = [];
  class FakePrismaClient {
    constructor(opts) {
      calls.push(["ctor", opts]);
    }
    async $connect() {
      calls.push(["connect"]);
    }
    async $disconnect() {
      calls.push(["disconnect"]);
    }
    async $queryRawUnsafe(sql, ...params) {
      calls.push(["query", sql, params]);
      if (sql.includes("COUNT(*)")) return [{ count: 2n }];
      return [{ id: "rt-1", expiresAt: new Date("2026-01-01T00:00:00.000Z") }];
    }
    async $executeRawUnsafe(sql, ...params) {
      calls.push(["exec", sql, params]);
      return 2;
    }
  }

  const adapter = await createPostgresAdapter("postgresql://user:pass@127.0.0.1:5432/db", {
    PrismaClientClass: FakePrismaClient
  });
  const cutoff = new Date("2026-11-10T00:00:00.000Z");
  assert.equal(await adapter.countColdCandidates({ tableName: "RefreshToken", cutoff }), 2);
  const batch = await adapter.fetchColdBatch({
    tableName: "RefreshToken",
    cutoff,
    afterTimestamp: null,
    afterId: null,
    limit: 500
  });
  assert.equal(batch.length, 1);
  assert.equal(
    await adapter.pruneArchivedIds({ tableName: "RefreshToken", cutoff, ids: ["rt-1", "rt-2"] }),
    2
  );
  await adapter.close();

  assert.equal(calls[1][0], "connect");
  assert.equal(calls[2][2][0], "2026-11-10T00:00:00.000Z");
  assert.deepEqual(calls[4][2], [["rt-1", "rt-2"], "2026-11-10T00:00:00.000Z"]);
  assert.equal(calls[5][0], "disconnect");
});

test("AuditLog with --allow-audit-prune still uploads cold COS snapshot when 0 rows are prunable (only immutable rows exist)", async () => {
  const uploadedKeys = [];
  let pruneCalls = 0;
  const db = {
    async countColdCandidates({ excludeProtectedAuditRows }) {
      // 2 immutable cold AuditLog rows exist, 0 non-immutable prunable rows exist
      return excludeProtectedAuditRows ? 0 : 2;
    },
    async fetchColdBatch({ afterId }) {
      if (afterId) return [];
      return [
        {
          id: "al-imm-1",
          businessType: "project_expense_request",
          action: "project_expense.finance.record",
          createdAt: "2025-01-10T00:00:00.000Z"
        },
        {
          id: "al-imm-2",
          businessType: "project_expense_request",
          action: "project_expense.receipt.confirm",
          createdAt: "2025-01-11T00:00:00.000Z"
        }
      ];
    },
    async pruneArchivedIds() {
      pruneCalls += 1;
      return 0;
    }
  };

  const report = await runColdArchival({
    mode: "apply",
    tables: ["AuditLog"],
    allowAuditPrune: true,
    cosConfig: VALID_COS_CONFIG,
    db,
    now: NOW,
    uploadFn: async ({ file, objectKey }) => {
      const content = await readFile(file);
      const sha256 = createHash("sha256").update(content).digest("hex");
      uploadedKeys.push(objectKey);
      return { objectKey, sha256, size: content.length };
    }
  });

  const auditResult = report.tables[0];
  assert.equal(auditResult.status, "archived_snapshot_only");
  assert.equal(auditResult.candidateCount, 2);
  assert.equal(auditResult.archivedRows, 2);
  assert.equal(auditResult.prunedRows, 0);
  assert.equal(pruneCalls, 0);
  assert.equal(uploadedKeys.length, 2);
});
