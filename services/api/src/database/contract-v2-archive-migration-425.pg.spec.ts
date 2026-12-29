import { PrismaClient } from "@prisma/client";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import {
  ARCHIVE_IMAGES_UPWARD_ADMISSION_SHA256,
  ARCHIVE_IMAGES_UPWARD_PROJECTION_SHA256,
  OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256,
  OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256
} from "../contract/contract-upward-direct-source-pins";

const API_ROOT = resolve(__dirname, "../..");
const REPO_ROOT = resolve(API_ROOT, "../..");
const MIGRATIONS_ROOT = join(API_ROOT, "prisma", "migrations");
const MIGRATION_424 = "20261225030000_project_owner_contract_trigger_and_takeover_guard";
const MIGRATION_425 = "20261229010000_cashier_transfer_batch_merge_void_and_priority";
const MIGRATION_426 = "20261229020000_contract_v2_archive_images_and_staff_scope";
const MIGRATION_426_SQL_PATH = join(MIGRATIONS_ROOT, MIGRATION_426, "migration.sql");
const MANIFEST_PATH = join(API_ROOT, "prisma", "database-dynamic-gate-manifest.json");
const STAGED_TAIL_PATH = join(API_ROOT, "prisma", "local-staged-tail-qualification.cjs");
const GATE_353_PATH = join(API_ROOT, "prisma", "dynamic-gate-353.cjs");
const DYNAMIC_RUNNER_PATH = join(API_ROOT, "prisma", "run-database-dynamic-gate-local.cjs");
const POL21_PATH = join(REPO_ROOT, "scripts", "lib", "pol21-cross-domain-acceptance.mjs");
const UPWARD_CATALOG_PATH = join(API_ROOT, "src", "contract", "contract-upward-archive-catalog.ts");
const UPWARD_NATIVE_PATH = join(API_ROOT, "src", "contract", "contract-upward-direct-archive-native.ts");
const PRISMA_CLI = require.resolve("prisma/build/index.js");

const EXPECTED_TERMINAL_CHECKSUM =
  "f09048346d3efb0e836a0ff75aedd184c86dff6a89384b4839516a6420041387";
const EXPECTED_CANDIDATE426 =
  "dfb5355287159353c942e7ad2fe1e6dadb233cdbcc031284a4b3a66bc88a7900";
const EXPECTED_PARENT_GUARD_SUCCESSOR_SHA256 =
  "ae996bb90dc67e430a6ac1733b54fe0ca79fc4dab22512c48e55e605379919b9";
const EXPECTED_MANIFEST_SUCCESSOR_SHA256 =
  "9a8996fb0466d1d481a94af34ceda6e94ccee850baa96939db0a1256fdf249ec";
const EXPECTED_CORE_PRIOR_SHA256 =
  "61561ef151ea3448032dd8a5fee3d20fd82d95593388794314fdaf28266ea32d";
const EXPECTED_CORE_SUCCESSOR_SHA256 =
  "a2433a7cb4071f44a7b42c12514d2607cfb4ffa262f67288ae9cbf0b0648f6c8";

function sha256Hex(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function stripSqlComments(sql: string): string {
  return sql.replace(/\/\*[\s\S]*?\*\//gu, "").replace(/--[^\n]*/gu, "");
}

function assertDisposableLocalDatabaseUrl(raw: string): string {
  if (process.env.NODE_ENV === "production") {
    throw new Error("Migration #425 PG16 spec refuses NODE_ENV=production");
  }
  const url = new URL(raw);
  if (
    !["postgresql:", "postgres:"].includes(url.protocol) ||
    !["127.0.0.1", "localhost", "::1"].includes(url.hostname)
  ) {
    throw new Error("Migration #425 PG16 spec refuses non-local database targets");
  }
  if (!/^\/jiangkong_(?:payment_execution_concurrency|m425)[a-z0-9_]*$/u.test(url.pathname)) {
    throw new Error(`Migration #425 PG16 spec refuses non-disposable database ${url.pathname}`);
  }
  return url.toString();
}

function applyMigration425Sql(databaseUrl: string) {
  execFileSync(
    process.execPath,
    [PRISMA_CLI, "db", "execute", "--file", MIGRATION_426_SQL_PATH, "--url", databaseUrl],
    {
      cwd: API_ROOT,
      env: { ...process.env, CHECKPOINT_DISABLE: "1" },
      stdio: "pipe",
      timeout: 120_000
    }
  );
}

describe("Migration #426 static contract & STAGED_CANDIDATE426_QUALIFICATION", () => {
  const sql = readFileSync(MIGRATION_426_SQL_PATH, "utf8");
  const executableSql = stripSqlComments(sql);

  it("synchronizes ledger, manifest, dynamic-gate-353, runner, POL-21, staged tail, and TypeScript sealed closure pins", () => {
    const dirs = readdirSync(MIGRATIONS_ROOT, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && /^\d{14}_/u.test(entry.name))
      .map((entry) => entry.name)
      .sort((a, b) => a.localeCompare(b, "en"));

    expect(dirs.indexOf(MIGRATION_424)).toBe(423);
    expect(dirs.indexOf(MIGRATION_425)).toBe(424);
    expect(dirs.indexOf(MIGRATION_426)).toBe(425);
    expect(dirs.length).toBeGreaterThanOrEqual(426);

    const ledger426 = dirs.slice(0, 426).map((name) => ({
      name,
      sha256: sha256Hex(readFileSync(join(MIGRATIONS_ROOT, name, "migration.sql"))),
      finished: true,
      rolledBack: false
    }));
    expect(ledger426[425]?.name).toBe(MIGRATION_426);
    expect(ledger426[425]?.sha256).toBe(EXPECTED_TERMINAL_CHECKSUM);
    expect(sha256Hex(JSON.stringify(ledger426))).toBe(EXPECTED_CANDIDATE426);

    const manifest = JSON.parse(readFileSync(MANIFEST_PATH, "utf8")) as {
      migrationBaseline: {
        expectedDirectoryCount: number;
        terminalMigration: string;
        terminalMigrationChecksum: string;
      };
    };
    expect(manifest.migrationBaseline.expectedDirectoryCount).toBeGreaterThanOrEqual(426);
    if (manifest.migrationBaseline.expectedDirectoryCount === 426) {
      expect(manifest.migrationBaseline.terminalMigration).toBe(MIGRATION_426);
      expect(manifest.migrationBaseline.terminalMigrationChecksum).toBe(EXPECTED_TERMINAL_CHECKSUM);
    }

    const stagedTail = readFileSync(STAGED_TAIL_PATH, "utf8");
    expect(stagedTail).toContain(`CANDIDATE426='${EXPECTED_CANDIDATE426}'`);
    expect(stagedTail).toContain("fullLedger.length===426&&fullHash===CANDIDATE426");

    const requireFromHere = createRequire(__filename);
    const gate353 = requireFromHere(GATE_353_PATH) as {
      commandFor426?: unknown;
      unadmittedGroups426?: unknown;
      matchesBaseline426?: (baseline: unknown) => boolean;
    };
    expect(typeof gate353.commandFor426).toBe("function");
    expect(typeof gate353.unadmittedGroups426).toBe("function");
    expect(typeof gate353.matchesBaseline426).toBe("function");
    if (manifest.migrationBaseline.expectedDirectoryCount === 426) {
      expect(gate353.matchesBaseline426?.(manifest.migrationBaseline)).toBe(true);
    }

    const runner = readFileSync(DYNAMIC_RUNNER_PATH, "utf8");
    expect(runner).toContain("matchesBaseline426");

    const pol21 = readFileSync(POL21_PATH, "utf8");
    expect(pol21).toContain("migrationCount === 426");
    expect(pol21).toContain("gate353.matchesBaseline426");

    // Sealed closure pin parity between SQL and TypeScript runtime pins
    expect(sql).toContain(EXPECTED_PARENT_GUARD_SUCCESSOR_SHA256);
    expect(sql).toContain(EXPECTED_CORE_PRIOR_SHA256);
    expect(sql).toContain(EXPECTED_CORE_SUCCESSOR_SHA256);
    expect(sql).toContain(OWNER_CONTRACT_TRIGGER_UPWARD_PROJECTION_SHA256);
    expect(sql).toContain(ARCHIVE_IMAGES_UPWARD_PROJECTION_SHA256);
    expect(sql).toContain(OWNER_CONTRACT_TRIGGER_UPWARD_ADMISSION_SHA256);
    expect(sql).toContain(ARCHIVE_IMAGES_UPWARD_ADMISSION_SHA256);

    const catalogTs = readFileSync(UPWARD_CATALOG_PATH, "utf8");
    expect(catalogTs).toContain("ARCHIVE_IMAGES_UPWARD_PROJECTION_SHA256");
    expect(catalogTs).toContain(EXPECTED_PARENT_GUARD_SUCCESSOR_SHA256);
    expect(catalogTs).toContain(EXPECTED_MANIFEST_SUCCESSOR_SHA256);

    const nativeTs = readFileSync(UPWARD_NATIVE_PATH, "utf8");
    expect(nativeTs).toContain("ARCHIVE_IMAGES_UPWARD_ADMISSION_SHA256");
  });

  it("satisfies migration safety: atomic transaction, zero CONCURRENTLY, zero PUBLIC grants, zero new triggers on 8 sealed tables, and exact function security", () => {
    expect(executableSql).toMatch(/\bBEGIN;/u);
    expect(executableSql).toMatch(/\bCOMMIT;/u);
    expect(executableSql).not.toMatch(/\bCONCURRENTLY\b/iu);
    expect(executableSql).not.toMatch(/GRANT\b[\s\S]*?\bTO\s+PUBLIC\b/iu);
    expect(sql).toContain("NOT BETWEEN 0 AND 20");
    expect(sql).toContain("IN ('application/pdf','image/jpeg','image/png','image/webp')");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.jg_assert_contract_archive_v2_manifest(TEXT) FROM PUBLIC;");
    expect(sql).toContain("REVOKE ALL ON FUNCTION public.jg_submit_contract_signed_change_v1(");
    expect(sql).toContain("GRANT EXECUTE ON FUNCTION public.jg_submit_contract_signed_change_v1(");

    for (const sealedTable of [
      "Project",
      "Contract",
      "ContractVersion",
      "PaymentTermsVersion",
      "ContractArchiveFile",
      "ContractArchiveEvidenceFile",
      "ContractDraftAttachment",
      "FileObject"
    ]) {
      const triggerPattern = new RegExp(
        `(?:CREATE|DROP|ALTER)\\s+(?:CONSTRAINT\\s+)?TRIGGER[\\s\\S]{0,200}ON\\s+(?:public\\.)?"${sealedTable}"`,
        "iu"
      );
      expect(executableSql).not.toMatch(triggerPattern);
    }
  });
});

const ownerUrl = process.env.MIGRATION425_PG16_OWNER_DATABASE_URL?.trim();
const describePg16 = ownerUrl ? describe : describe.skip;

describePg16("Migration #425 real PostgreSQL 16 verification", () => {
  jest.setTimeout(60_000);

  let prisma: PrismaClient;
  let validatedUrl: string;

  beforeAll(async () => {
    validatedUrl = assertDisposableLocalDatabaseUrl(ownerUrl!);
    prisma = new PrismaClient({ datasources: { db: { url: validatedUrl } } });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  it("applies cleanly and is double-apply idempotent with exact prosrc SHA-256 and role grants", async () => {
    // Re-apply migration #425 to prove double-apply idempotency
    applyMigration425Sql(validatedUrl);

    // 1. ContractArchiveEvidenceFile CHECK constraint allows PDF/JPEG/PNG/WEBP
    const checks = await prisma.$queryRaw<Array<{ condef: string }>>`
      SELECT pg_catalog.pg_get_constraintdef(c.oid) AS condef
      FROM pg_catalog.pg_constraint c
      WHERE c.conrelid = 'public."ContractArchiveEvidenceFile"'::regclass
        AND c.contype = 'c'
        AND pg_catalog.pg_get_constraintdef(c.oid) LIKE '%mimeType%'
    `;
    expect(checks).toHaveLength(1);
    expect(checks[0]?.condef).toContain("image/jpeg");
    expect(checks[0]?.condef).toContain("image/png");
    expect(checks[0]?.condef).toContain("image/webp");
    expect(checks[0]?.condef).toContain("application/pdf");

    // 2. jg_assert_contract_archive_v2_manifest prosrc SHA-256 & 0..20 check
    const manifestRows = await prisma.$queryRaw<Array<{ prosrc: string }>>`
      SELECT prosrc FROM pg_catalog.pg_proc
      WHERE oid = 'public.jg_assert_contract_archive_v2_manifest(text)'::regprocedure
    `;
    expect(manifestRows).toHaveLength(1);
    expect(manifestRows[0]!.prosrc).toContain("NOT BETWEEN 0 AND 20");
    expect(sha256Hex(manifestRows[0]!.prosrc)).toBe(EXPECTED_MANIFEST_SUCCESSOR_SHA256);

    // 3. jg_contract_archive_v2_parent_guard accepts 4 MIME types
    const parentRows = await prisma.$queryRaw<Array<{ prosrc: string }>>`
      SELECT prosrc FROM pg_catalog.pg_proc
      WHERE oid = 'public.jg_contract_archive_v2_parent_guard()'::regprocedure
    `;
    expect(parentRows).toHaveLength(1);
    expect(parentRows[0]!.prosrc).toContain("'application/pdf','image/jpeg','image/png','image/webp'");

    // 4. jg_submit_contract_signed_change_v1 supports company/project UserPosition contract_staff,
    //    is SECURITY DEFINER, has no PUBLIC execute, and grants execute to jiangkong_runtime when present
    const signedChangeRows = await prisma.$queryRaw<
      Array<{ prosrc: string; prosecdef: boolean; public_exec: boolean; runtime_exec: boolean | null }>
    >`
      SELECT
        p.prosrc,
        p.prosecdef,
        pg_catalog.has_function_privilege('public', p.oid, 'EXECUTE') AS public_exec,
        CASE WHEN EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'jiangkong_runtime')
          THEN pg_catalog.has_function_privilege('jiangkong_runtime', p.oid, 'EXECUTE')
          ELSE NULL
        END AS runtime_exec
      FROM pg_catalog.pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace
        AND p.proname = 'jg_submit_contract_signed_change_v1'
    `;
    if (signedChangeRows.length > 0) {
      expect(signedChangeRows[0]!.prosecdef).toBe(true);
      expect(signedChangeRows[0]!.public_exec).toBe(false);
      expect(signedChangeRows[0]!.prosrc).toContain("pos.\"key\"='contract_staff'");
      expect(signedChangeRows[0]!.prosrc).toContain('up."projectId" IS NULL OR up."projectId"=project_id');
      if (signedChangeRows[0]!.runtime_exec !== null) {
        expect(signedChangeRows[0]!.runtime_exec).toBe(true);
      }
    }

    // 5. Rejects unsupported MIME type (text/plain) on ContractArchiveEvidenceFile CHECK
    await expect(
      prisma.$executeRaw`
        INSERT INTO public."ContractArchiveEvidenceFile"
          ("id","archiveFileId","contractVersionId","fileId","displayOrder","mimeType","sizeBytes","contentSha256")
        VALUES
          (${randomUUID()}, ${randomUUID()}, ${randomUUID()}, ${randomUUID()}, 0, 'text/plain', 10, ${"a".repeat(64)})
      `
    ).rejects.toThrow();
  });
});
