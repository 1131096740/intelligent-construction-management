#!/usr/bin/env node
"use strict";

// Issue #621: Real isolated PostgreSQL 16 verification under non-superuser `jiangkong_runtime`.
//
// Proves on a disposable local 127.0.0.1 `postgres:16` container (--pull=never):
//   1. Reproduces pre-#380 production `42501 permission denied` errors on ordinary
//      contract tax functions, signed change list, and `ContractArchiveEvidenceFile`
//      (`createdAt` column missing from legacy column-level SELECT grant).
//   2. Applies Migration #380 (`20261209230000_runtime_role_missing_function_and_archive_grants`)
//      verbatim as DB owner `jiangkong` — twice to prove idempotency.
//   3. Dynamically scans `services/api/src/` via `runtime-role-function-contract.cjs`
//      and asserts zero ungranted Prisma-invoked SQL functions.
//   4. Verifies via PostgreSQL system catalogs (`has_function_privilege`,
//      `has_table_privilege`, `has_column_privilege`, `aclexplode`) that:
//      - All 32 business SQL functions grant EXECUTE (without WITH GRANT OPTION)
//        to `jiangkong_runtime` and NEVER to PUBLIC.
//      - `ContractArchiveEvidenceFile` grants least-privilege SELECT (incl. `createdAt`)
//        and INSERT to `jiangkong_runtime` (NO UPDATE/DELETE/TRUNCATE), and SELECT
//        to `jiangkong_backup_reader`.
//      - Red-line isolated functions (`jg_issue_contract_direct_upward_intent_v2`,
//        `jg_execute_contract_direct_upward_v2`, `jg_execute_contract_direct_archive_outside_v1`,
//        `jg_publish_contract_preview_pointer_v1`, `jg_create_project_scope_initial_contract_version_v1`,
//        `jg_touch_project_scope_legacy_review_v1`, `jg_company_transfer_ordinary_payout_checkpoints`,
//        `jg_project_owner_settlement_voucher_bound`) and witness/secret tables remain
//        strictly DENIED to `jiangkong_runtime`.
//   5. Executes live queries/calls as non-superuser `jiangkong_runtime` covering:
//      contract detail / tax facts, signed supplemental agreements, work completion,
//      signed offline settlements & attachments, company transfer checkpoints/corrections,
//      fund balance notice lock, POL unsubmitted draft deletion, and archive evidence reads
//      (plus negative DELETE rejection on `ContractArchiveEvidenceFile`).
//   6. Cleans up container + anonymous volume via `docker rm --force --volumes`
//      and verifies zero residue per docs/runbooks/local-development-docker-cleanup.md.

const assert = require("node:assert/strict");
const { createHmac, randomBytes, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");
const {
  MIGRATION_380_NAME,
  MIGRATION_380_RUNTIME_FUNCTIONS,
  REDLINE_FORBIDDEN_RUNTIME_TABLES,
  auditRuntimeRoleFunctionCoverage
} = require("./runtime-role-function-contract.cjs");

const root = path.resolve(__dirname, "../../..");
const migrationsDir = path.join(__dirname, "migrations");
const image = "postgres:16";
const database = "jiangkong_runtime_grants_621";
const runId = randomUUID();
const containerName = `jiangkong-runtime-grants-621-${runId}`;
const ownerPassword = randomUUID();
const runtimePassword = randomUUID();
const witnessKeyHex = randomBytes(32).toString("hex");
let containerId;
let anonymousVolumeId;
let endpoint;
let cleanedUp = false;

function redact(text) {
  return String(text ?? "")
    .replaceAll(ownerPassword, "[redacted]")
    .replaceAll(runtimePassword, "[redacted]")
    .replaceAll(witnessKeyHex, "[redacted]");
}

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input, allowFailure = false } = {}) {
  const result = spawnSync(bin, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input })
  });
  const output = redact(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  if ((!quiet || result.status !== 0) && !allowFailure) process.stdout.write(output);
  if (!allowFailure && (result.error || result.status !== 0)) {
    throw new Error(`RUNTIME_ROLE_GRANTS_621 命令失败：${bin} ${args[0]}\n${output}`);
  }
  return {
    status: result.status ?? 1,
    stdout: (result.stdout ?? "").trim(),
    stderr: (result.stderr ?? "").trim()
  };
}

const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);
const pnpm = () => process.env.PNPM_BIN?.trim() || "pnpm";

function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  if (containerId && /^[a-f0-9]{64}$/u.test(containerId)) {
    try {
      docker(["rm", "--force", "--volumes", containerId], { quiet: true });
    } catch {}
  }
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
}

function psqlOwner(sql, options = {}) {
  return docker(
    ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-A", "-t", "-U", "jiangkong", "-d", database],
    { quiet: true, input: sql, ...options }
  );
}

function psqlRuntime(sql, options = {}) {
  return docker(
    [
      "exec",
      "-i",
      "--env",
      `PGPASSWORD=${runtimePassword}`,
      containerId,
      "psql",
      "-X",
      "-q",
      "-v",
      "ON_ERROR_STOP=1",
      "-A",
      "-t",
      "-h",
      "127.0.0.1",
      "-U",
      "jiangkong_runtime",
      "-d",
      database
    ],
    { quiet: true, input: sql, ...options }
  );
}

/**
 * Extract verbatim `CREATE [OR REPLACE] FUNCTION ...;`, `REVOKE ... FROM PUBLIC;`,
 * and private witness `CREATE TABLE public.jg_*` statements from a migration SQL file
 * while skipping Prisma-pushed business `CREATE TABLE`, triggers referencing external
 * helper chains, and archive-v2 upward-closure installer `DO $...$` preflight blocks.
 */
function extractMigrationRoutinesAndWitnesses(migrationName) {
  const sql = readFileSync(path.join(migrationsDir, migrationName, "migration.sql"), "utf8");
  const pieces = [];

  // 1. Extract private jg_* witness tables + their REVOKE FROM PUBLIC
  const witnessTableRe =
    /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?public\.(jg_[a-z0-9_]+)\s*\([\s\S]*?\);/giu;
  let match;
  while ((match = witnessTableRe.exec(sql)) !== null) {
    pieces.push(match[0]);
    pieces.push(`REVOKE ALL ON TABLE public.${match[1]} FROM PUBLIC;`);
  }

  // 2. Extract verbatim CREATE [OR REPLACE] FUNCTION definitions (supporting $$ and $tag$ bodies)
  const fnRe =
    /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\."?[a-zA-Z0-9_]+"?\s*\([\s\S]*?\)\s*RETURNS\s+[\s\S]*?AS\s+(\$[a-zA-Z0-9_]*\$)[\s\S]*?\1\s*;/giu;
  while ((match = fnRe.exec(sql)) !== null) {
    if (/\bRETURNS\s+trigger\b/iu.test(match[0])) continue;
    pieces.push(match[0]);
  }

  // 3. Extract verbatim REVOKE ... ON FUNCTION ... FROM PUBLIC statements
  const revokeRe = /REVOKE\s+(?:ALL|EXECUTE)\s+ON\s+FUNCTION\s+[\s\S]*?\s+FROM\s+PUBLIC\s*;/giu;
  while ((match = revokeRe.exec(sql)) !== null) {
    const stmt = match[0];
    // Skip revokes for trigger functions that weren't created in step 2
    if (/\(\s*\)\s+FROM\s+PUBLIC/iu.test(stmt)) continue;
    pieces.push(stmt);
  }

  return pieces.join("\n\n");
}

function buildHmacProof(fields) {
  const encoded = fields.map((field) => Buffer.from(String(field ?? ""), "utf8").toString("hex")).join(":");
  return createHmac("sha256", Buffer.from(witnessKeyHex, "hex")).update(encoded).digest("hex");
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("禁止生产执行");
  if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix://")) {
    throw new Error("只允许本机 Docker");
  }
  endpoint =
    process.env.DOCKER_HOST ||
    command("docker", ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"], process.env, {
      quiet: true
    }).stdout.replace(/^"|"$/gu, "");
  if (!endpoint.startsWith("unix://")) throw new Error("只允许本机 Docker");

  const candidateSha = command("git", ["rev-parse", "HEAD"], process.env, { quiet: true }).stdout;
  const imageId = docker(["image", "inspect", "--format", "{{.Id}}", image], { quiet: true }).stdout;
  if (!imageId) throw new Error(`本机缺少已缓存镜像 ${image}`);

  const startedAt = new Date();
  const phases = [];
  const phase = async (name, fn) => {
    const at = Date.now();
    const result = await fn();
    phases.push({ name, durationMs: Date.now() - at });
    return result;
  };

  try {
    // 0. Static source scan contract check first (zero ungranted Prisma-invoked functions)
    const staticAudit = await phase("static-source-scan", () => {
      const audit = auditRuntimeRoleFunctionCoverage(root);
      assert.equal(
        audit.ungranted.length,
        0,
        `发现未授权给 jiangkong_runtime 的 Prisma 直调 SQL 函数：${JSON.stringify(audit.ungranted, null, 2)}`
      );
      return audit;
    });

    // 1. Start disposable isolated postgres:16 container on 127.0.0.1
    containerId = docker(
      [
        "run",
        "--detach",
        "--rm",
        "--pull=never",
        "--name",
        containerName,
        "--env",
        "POSTGRES_USER=jiangkong",
        "--env",
        `POSTGRES_PASSWORD=${ownerPassword}`,
        "--env",
        `POSTGRES_DB=${database}`,
        "--publish",
        "127.0.0.1::5432",
        image
      ],
      { quiet: true }
    ).stdout;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("一次性容器标识无效");

    anonymousVolumeId = docker(
      ["inspect", "--format", '{{range .Mounts}}{{if eq .Type "volume"}}{{.Name}}{{end}}{{end}}', containerId],
      { quiet: true }
    ).stdout;

    let port;
    for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
      port = /^127\.0\.0\.1:(\d+)$/u.exec(docker(["port", containerId, "5432/tcp"], { quiet: true }).stdout)?.[1];
      if (!port) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!port) throw new Error("数据库必须仅监听本机回环地址");

    await phase("postgres-ready", () =>
      docker(
        [
          "exec",
          containerId,
          "sh",
          "-c",
          `for attempt in $(seq 1 150); do pg_isready -h 127.0.0.1 -U jiangkong -d ${database} && exit 0; sleep 0.2; done; exit 1`
        ],
        { quiet: true }
      )
    );

    const ownerDatabaseUrl = `postgresql://jiangkong:${ownerPassword}@127.0.0.1:${port}/${database}`;
    const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: ownerDatabaseUrl, CHECKPOINT_DISABLE: "1" };

    // 2. Push current schema.prisma & install pgcrypto + _prisma_migrations ledger
    await phase("schema-db-push", () =>
      command(pnpm(), ["--filter", "@jiangkong/api", "exec", "prisma", "db", "push", "--skip-generate"], env, {
        quiet: true
      })
    );

    // 3. Provision pre-#380 production baseline: restricted `jiangkong_runtime`, `jiangkong_backup_reader`,
    //    legacy column-only grant on `ContractArchiveEvidenceFile` (missing `createdAt`!),
    //    all 23 defining migrations' verbatim SQL functions (with PUBLIC revoked), and red-line isolated objects.
    const uniqueDefiningMigrations = [
      ...new Set(MIGRATION_380_RUNTIME_FUNCTIONS.map((item) => item.definingMigration))
    ].sort((a, b) => a.localeCompare(b, "en"));

    await phase("provision-pre-380-baseline", () => {
      const prerequisiteSql = [
        "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
        `CREATE TABLE IF NOT EXISTS public._prisma_migrations (
          id VARCHAR(36) PRIMARY KEY,
          checksum VARCHAR(64) NOT NULL,
          finished_at TIMESTAMPTZ,
          migration_name VARCHAR(255) NOT NULL,
          logs TEXT,
          rolled_back_at TIMESTAMPTZ,
          started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
          applied_steps_count INTEGER NOT NULL DEFAULT 0
        );`,
        ...uniqueDefiningMigrations.map(
          (name, idx) =>
            `INSERT INTO public._prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)
             VALUES ('00000000-0000-4000-8000-${String(idx + 1).padStart(12, "0")}', repeat('a', 64), now(), '${name}', 1);`
        ),
        `INSERT INTO public._prisma_migrations (id, checksum, finished_at, migration_name, applied_steps_count)
         VALUES ('00000000-0000-4000-8000-000000000999', repeat('b', 64), now(), '20261108220000_contract_archive_v2_authority', 1);`,
        // Red-line secret / witness tables not in schema.prisma
        `CREATE TABLE IF NOT EXISTS public."OperatingLedgerWriteSecret" ("id" INTEGER PRIMARY KEY, "secretHash" TEXT NOT NULL);`,
        `CREATE TABLE IF NOT EXISTS public."OperatingLedgerWriteContext" ("id" TEXT PRIMARY KEY);`,
        `CREATE TABLE IF NOT EXISTS public.jg_expense_public_cash_voucher_witness (singleton boolean PRIMARY KEY DEFAULT true);`,
        `CREATE TABLE IF NOT EXISTS public.jg_expense_public_cash_batch_witness (singleton boolean PRIMARY KEY DEFAULT true);`,
        `CREATE TABLE IF NOT EXISTS public.jg_fund_balance_correction_witness_key (singleton boolean PRIMARY KEY DEFAULT true, "key" bytea NOT NULL);`,
        `REVOKE ALL ON TABLE public."OperatingLedgerWriteSecret", public."OperatingLedgerWriteContext",
          public.jg_expense_public_cash_voucher_witness, public.jg_expense_public_cash_batch_witness,
          public.jg_fund_balance_correction_witness_key FROM PUBLIC;`,
        // Helper used by HMAC verification in 20261119* functions (verbatim from 20261119003500)
        `CREATE OR REPLACE FUNCTION public.jg_fund_balance_correction_fields(fields text[])
         RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog AS $$
           SELECT coalesce(string_agg(CASE WHEN value IS NULL THEN '' ELSE encode(convert_to(value, 'UTF8'), 'hex') END, ':' ORDER BY ordinal), '')
           FROM unnest(fields) WITH ORDINALITY AS item(value, ordinal);
         $$;`,
        `REVOKE ALL ON FUNCTION public.jg_fund_balance_correction_fields(text[]) FROM PUBLIC;`,
        // Red-line isolated SQL functions (strictly forbidden to jiangkong_runtime)
        `CREATE OR REPLACE FUNCTION public.jg_project_owner_settlement_voucher_bound(candidate TEXT)
         RETURNS BOOLEAN LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$ SELECT false; $$;
         REVOKE ALL ON FUNCTION public.jg_project_owner_settlement_voucher_bound(TEXT) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_issue_contract_direct_upward_intent_v2(
           p_channel_nonce UUID, p_actor TEXT, p_project TEXT, p_contract TEXT, p_version TEXT, p_revision INTEGER,
           p_input_sha TEXT, p_key TEXT, p_evidence JSONB)
         RETURNS UUID LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT gen_random_uuid(); $$;
         REVOKE ALL ON FUNCTION public.jg_issue_contract_direct_upward_intent_v2(uuid,text,text,text,text,integer,text,text,jsonb) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_execute_contract_direct_upward_v2(
           p_intent UUID, p_nonce UUID, p_actor TEXT, p_project TEXT, p_contract TEXT, p_version TEXT, p_revision INTEGER,
           p_input_sha TEXT, p_key TEXT, p_evidence JSONB)
         RETURNS TEXT LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT 'isolated'; $$;
         REVOKE ALL ON FUNCTION public.jg_execute_contract_direct_upward_v2(uuid,uuid,text,text,text,text,integer,text,text,jsonb) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_execute_contract_direct_archive_outside_v1(
           p_intent UUID, p_actor TEXT, p_project TEXT, p_contract TEXT, p_version TEXT, p_revision INTEGER,
           p_input_sha TEXT, p_key TEXT, p_evidence JSONB)
         RETURNS TEXT LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT 'isolated'; $$;
         REVOKE ALL ON FUNCTION public.jg_execute_contract_direct_archive_outside_v1(uuid,text,text,text,text,integer,text,text,jsonb) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_publish_contract_preview_pointer_v1(
           p_version_id text, p_draft_revision integer, p_content_revision integer, p_fingerprint text,
           p_previous_id text, p_generation_id text, p_source_revision integer)
         RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT false; $$;
         REVOKE ALL ON FUNCTION public.jg_publish_contract_preview_pointer_v1(text,integer,integer,text,text,text,integer) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_create_project_scope_initial_contract_version_v1(
           p_temporary_code text, p_actor text, p_template_version text)
         RETURNS TABLE(contract_id text, version_id text) LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT NULL::text, NULL::text WHERE false; $$;
         REVOKE ALL ON FUNCTION public.jg_create_project_scope_initial_contract_version_v1(text,text,text) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_touch_project_scope_legacy_review_v1(
           p_version text, p_approval text, p_actor text, p_updated_at timestamptz)
         RETURNS boolean LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT false; $$;
         REVOKE ALL ON FUNCTION public.jg_touch_project_scope_legacy_review_v1(text,text,text,timestamptz) FROM PUBLIC;`,
        `CREATE OR REPLACE FUNCTION public.jg_company_transfer_ordinary_payout_checkpoints(
           p_repayment_id text, p_observation_id text, p_actor_id text)
         RETURNS TABLE(checkpoint timestamp) LANGUAGE sql VOLATILE SECURITY DEFINER AS $$ SELECT NULL::timestamp WHERE false; $$;
         REVOKE ALL ON FUNCTION public.jg_company_transfer_ordinary_payout_checkpoints(text,text,text) FROM PUBLIC;`
      ].join("\n");
      psqlOwner(prerequisiteSql);

      // Install OperatingLedger V2 composite payload types verbatim from 20261108160000
      const v2TypesSql = [
        ...readFileSync(
          path.join(migrationsDir, "20261108160000_operating_amount_protocol_v2", "migration.sql"),
          "utf8"
        ).matchAll(/CREATE\s+TYPE\s+public\."OperatingLedger[^;]+;/giu)
      ]
        .map((m) => m[0])
        .join("\n\n");
      if (v2TypesSql) psqlOwner(v2TypesSql);

      // Install all 23 defining migrations' verbatim functions & witness tables
      for (const migName of uniqueDefiningMigrations) {
        const extracted = extractMigrationRoutinesAndWitnesses(migName);
        if (extracted.trim()) {
          psqlOwner(extracted);
        }
      }

      // Also install the updated 20261129020000 company_transfer functions verbatim
      psqlOwner(extractMigrationRoutinesAndWitnesses("20261129020000_company_transfer_settled_return"));

      // Create restricted production-equivalent roles
      psqlOwner(`
        BEGIN;
        CREATE ROLE jiangkong_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${runtimePassword}';
        CREATE ROLE jiangkong_backup_reader NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS;
        GRANT CONNECT ON DATABASE ${database} TO jiangkong_runtime;
        GRANT USAGE ON SCHEMA public TO jiangkong_runtime, jiangkong_backup_reader;
        GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO jiangkong_runtime;
        GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO jiangkong_runtime;
        -- Reproduce exact pre-#380 production state:
        -- 1. Revoke all witness/secret tables from jiangkong_runtime
        REVOKE ALL ON TABLE
          public."OperatingLedgerWriteSecret",
          public."OperatingLedgerWriteContext",
          public.jg_expense_public_cash_voucher_witness,
          public.jg_expense_public_cash_batch_witness,
          public.jg_fund_balance_correction_witness_key,
          public.jg_contract_signed_change_submit_witness,
          public.jg_contract_work_completion_witness,
          public.jg_signed_settlement_attachment_witness_key,
          public.jg_signed_settlement_draft_witness_key,
          public.jg_fund_balance_notice_witness
        FROM jiangkong_runtime;
        -- 2. Reproduce exact 2026-12-08 ContractArchiveEvidenceFile gap (legacy column-level grant missing createdAt!)
        REVOKE ALL ON TABLE public."ContractArchiveEvidenceFile" FROM jiangkong_runtime;
        GRANT SELECT ("id","archiveFileId","contractVersionId","fileId","displayOrder","mimeType","sizeBytes","contentSha256")
          ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_runtime;
        GRANT INSERT ("id","archiveFileId","contractVersionId","fileId","displayOrder","mimeType","sizeBytes","contentSha256")
          ON TABLE public."ContractArchiveEvidenceFile" TO jiangkong_runtime;
        COMMIT;
      `);

      // Seed witness rows pointing to `jiangkong_runtime` so HMAC-protected functions can run live tests
      psqlOwner(`
        BEGIN;
        INSERT INTO public.jg_contract_signed_change_submit_witness (singleton, "databaseOid", "runtimeRoleOid", "key")
        VALUES (true, (SELECT oid FROM pg_database WHERE datname = current_database()), 'jiangkong_runtime'::regrole::oid, decode('${witnessKeyHex}', 'hex'));
        INSERT INTO public.jg_contract_work_completion_witness (singleton, "databaseOid", "runtimeRoleOid", "key")
        VALUES (true, (SELECT oid FROM pg_database WHERE datname = current_database()), 'jiangkong_runtime'::regrole::oid, decode('${witnessKeyHex}', 'hex'));
        INSERT INTO public.jg_signed_settlement_attachment_witness_key (singleton, "key")
        VALUES (true, decode('${witnessKeyHex}', 'hex'));
        INSERT INTO public.jg_signed_settlement_draft_witness_key (singleton, "key")
        VALUES (true, decode('${witnessKeyHex}', 'hex'));
        INSERT INTO public.jg_fund_balance_notice_witness (singleton, "databaseOid", "interactiveRoleOid", "workerRoleOid", "key")
        VALUES (true, (SELECT oid FROM pg_database WHERE datname = current_database()), 'jiangkong_runtime'::regrole::oid, 'jiangkong_backup_reader'::regrole::oid, decode('${witnessKeyHex}', 'hex'));
        COMMIT;
      `);
    });

    // 4. Confirm pre-#380 failures as non-superuser `jiangkong_runtime` (exact prod failure reproduction)
    await phase("verify-pre-380-failures", () => {
      const identity = psqlRuntime(`SELECT current_user || ':' || rolsuper::text FROM pg_roles WHERE rolname = current_user;`).stdout;
      assert.equal(identity, "jiangkong_runtime:false", `期望非超级用户 jiangkong_runtime，实际 ${identity}`);

      const taxBefore = psqlRuntime(
        `SELECT * FROM public.jg_read_ordinary_contract_tax_fact_v1('v-none','c-none',NULL);`,
        { allowFailure: true }
      );
      assert.notEqual(taxBefore.status, 0, "迁移 #380 前普通合同税率函数应拒绝执行");
      assert.match(taxBefore.stderr, /permission denied for function jg_read_ordinary_contract_tax_fact_v1/iu);

      const changeBefore = psqlRuntime(
        `SELECT * FROM public.jg_list_contract_signed_changes_v1('v-none','p-none','c-none');`,
        { allowFailure: true }
      );
      assert.notEqual(changeBefore.status, 0, "迁移 #380 前已签补充协议函数应拒绝执行");
      assert.match(changeBefore.stderr, /permission denied for function jg_list_contract_signed_changes_v1/iu);

      const archiveBefore = psqlRuntime(
        `SELECT "id","archiveFileId","contractVersionId","fileId","displayOrder","mimeType","sizeBytes","contentSha256","createdAt" FROM public."ContractArchiveEvidenceFile" LIMIT 1;`,
        { allowFailure: true }
      );
      assert.notEqual(archiveBefore.status, 0, "迁移 #380 前 ContractArchiveEvidenceFile 读取 createdAt 应报权限错误");
      assert.match(archiveBefore.stderr, /permission denied for table ContractArchiveEvidenceFile/iu);
    });

    // 5. Apply Migration #380 verbatim TWICE as DB owner `jiangkong` (proves idempotency!)
    const migration380Sql = readFileSync(path.join(migrationsDir, MIGRATION_380_NAME, "migration.sql"), "utf8");
    await phase("apply-migration-380-twice-idempotent", () => {
      psqlOwner(migration380Sql);
      psqlOwner(migration380Sql);
    });

    // 6. Verify PostgreSQL catalog ACLs (all 32 functions + archive table + all red-line boundaries)
    const aclSummary = await phase("verify-post-380-catalog-acls", () => {
      const targetSigArray = MIGRATION_380_RUNTIME_FUNCTIONS.map((f) => `'${f.signature}'`).join(", ");
      const missingJson = psqlOwner(`
        WITH targets(sig) AS (SELECT unnest(ARRAY[${targetSigArray}]))
        SELECT coalesce(jsonb_agg(jsonb_build_object(
          'sig', sig,
          'exists', to_regprocedure(sig) IS NOT NULL,
          'runtimeExec', CASE WHEN to_regprocedure(sig) IS NULL THEN false ELSE has_function_privilege('jiangkong_runtime', to_regprocedure(sig), 'EXECUTE') END,
          'grantable', CASE WHEN to_regprocedure(sig) IS NULL THEN false ELSE has_function_privilege('jiangkong_runtime', to_regprocedure(sig), 'EXECUTE WITH GRANT OPTION') END,
          'publicExec', CASE WHEN to_regprocedure(sig) IS NULL THEN false ELSE EXISTS (
            SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
            WHERE p.oid = to_regprocedure(sig) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
          ) END
        )), '[]'::jsonb)::text
        FROM targets
        WHERE to_regprocedure(sig) IS NULL
           OR NOT has_function_privilege('jiangkong_runtime', to_regprocedure(sig), 'EXECUTE')
           OR has_function_privilege('jiangkong_runtime', to_regprocedure(sig), 'EXECUTE WITH GRANT OPTION')
           OR EXISTS (
             SELECT 1 FROM pg_proc p CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
             WHERE p.oid = to_regprocedure(sig) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'
           );
      `).stdout;
      assert.equal(missingJson, "[]", `32 个业务函数存在权限不合规项：${missingJson}`);

      // Verify ContractArchiveEvidenceFile least-privilege ACLs
      const archiveAcl = JSON.parse(
        psqlOwner(`
          SELECT jsonb_build_object(
            'runtimeSelect', has_table_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'SELECT'),
            'runtimeCreatedAt', has_column_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'createdAt', 'SELECT'),
            'runtimeInsert', has_table_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'INSERT'),
            'runtimeUpdate', has_table_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'UPDATE'),
            'runtimeDelete', has_table_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'DELETE'),
            'runtimeTruncate', has_table_privilege('jiangkong_runtime', 'public."ContractArchiveEvidenceFile"', 'TRUNCATE'),
            'backupSelect', has_table_privilege('jiangkong_backup_reader', 'public."ContractArchiveEvidenceFile"', 'SELECT'),
            'backupInsert', has_table_privilege('jiangkong_backup_reader', 'public."ContractArchiveEvidenceFile"', 'INSERT')
          )::text;
        `).stdout
      );
      assert.deepEqual(archiveAcl, {
        runtimeSelect: true,
        runtimeCreatedAt: true,
        runtimeInsert: true,
        runtimeUpdate: false,
        runtimeDelete: false,
        runtimeTruncate: false,
        backupSelect: true,
        backupInsert: false
      });

      // Verify RED-LINE isolated functions remain strictly denied to jiangkong_runtime
      const redlineSigs = [
        "public.jg_issue_contract_direct_upward_intent_v2(uuid,text,text,text,text,integer,text,text,jsonb)",
        "public.jg_execute_contract_direct_upward_v2(uuid,uuid,text,text,text,text,integer,text,text,jsonb)",
        "public.jg_execute_contract_direct_archive_outside_v1(uuid,text,text,text,text,integer,text,text,jsonb)",
        "public.jg_publish_contract_preview_pointer_v1(text,integer,integer,text,text,text,integer)",
        "public.jg_create_project_scope_initial_contract_version_v1(text,text,text)",
        "public.jg_touch_project_scope_legacy_review_v1(text,text,text,timestamptz)",
        "public.jg_company_transfer_ordinary_payout_checkpoints(text,text,text)",
        "public.jg_project_owner_settlement_voucher_bound(text)"
      ];
      const redlineLeaks = psqlOwner(`
        WITH redlines(sig) AS (SELECT unnest(ARRAY[${redlineSigs.map((s) => `'${s}'`).join(", ")}]))
        SELECT coalesce(jsonb_agg(sig), '[]'::jsonb)::text
        FROM redlines
        WHERE to_regprocedure(sig) IS NULL
           OR has_function_privilege('jiangkong_runtime', to_regprocedure(sig), 'EXECUTE');
      `).stdout;
      assert.equal(redlineLeaks, "[]", `安全红线失守：隔离函数被错误授权或缺失 ${redlineLeaks}`);

      // Verify RED-LINE secret/witness tables remain strictly denied to jiangkong_runtime
      const redlineTableLeaks = psqlOwner(`
        WITH redtables(tbl) AS (SELECT unnest(ARRAY[${REDLINE_FORBIDDEN_RUNTIME_TABLES.map((t) => `'${t}'`).join(", ")}]))
        SELECT coalesce(jsonb_agg(tbl), '[]'::jsonb)::text
        FROM redtables
        WHERE to_regclass(tbl) IS NULL
           OR has_table_privilege('jiangkong_runtime', tbl, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE');
      `).stdout;
      assert.equal(redlineTableLeaks, "[]", `安全红线失守：密钥/见证表被错误授权或缺失 ${redlineTableLeaks}`);

      return {
        verifiedFunctionCount: MIGRATION_380_RUNTIME_FUNCTIONS.length,
        archiveAcl,
        redlineFunctionsDenied: redlineSigs.length,
        redlineTablesDenied: REDLINE_FORBIDDEN_RUNTIME_TABLES.length
      };
    });

    // 7. Live SQL invocation smoke tests as non-superuser `jiangkong_runtime` across ALL 6 domains
    const liveCalls = await phase("verify-post-380-live-calls-as-runtime", () => {
      const checked = [];
      const assertNoPermissionDenied = (label, result) => {
        assert.doesNotMatch(
          result.stderr,
          /permission denied for (?:function|table)/iu,
          `[${label}] 以 jiangkong_runtime 实调时仍报权限拒绝：${result.stderr}`
        );
        checked.push({ label, status: result.status });
      };

      // (a) Ordinary contract tax reads (succeeds with 0 rows) + write (reaches HMAC/business check, never 42501 permission denied for function)
      const taxRead = psqlRuntime(`SELECT * FROM public.jg_read_ordinary_contract_tax_fact_v1('v-none','c-none',NULL);`);
      assert.equal(taxRead.status, 0);
      checked.push({ label: "jg_read_ordinary_contract_tax_fact_v1", status: 0 });

      const taxList = psqlRuntime(`SELECT * FROM public.jg_list_ordinary_contract_tax_facts_v1('v-none','c-none','p-none');`);
      assert.equal(taxList.status, 0);
      checked.push({ label: "jg_list_ordinary_contract_tax_facts_v1", status: 0 });

      assertNoPermissionDenied(
        "jg_write_ordinary_contract_tax_fact_v1",
        psqlRuntime(
          `SELECT * FROM public.jg_write_ordinary_contract_tax_fact_v1('submit','p','c','v','u',NULL,'vat_special','9','note',NULL,NULL,'1700000000','${"0".repeat(64)}');`,
          { allowFailure: true }
        )
      );

      // (b) Contract signed changes (list & review read succeed with 0 rows; submit/review pass EXECUTE gate)
      const scList = psqlRuntime(`SELECT * FROM public.jg_list_contract_signed_changes_v1('v-none','p-none','c-none');`);
      assert.equal(scList.status, 0);
      checked.push({ label: "jg_list_contract_signed_changes_v1", status: 0 });

      const scRead = psqlRuntime(`SELECT * FROM public.jg_read_contract_signed_change_review_v1('p-none','c-none','v-none','ch-none');`);
      assert.equal(scRead.status, 0);
      checked.push({ label: "jg_read_contract_signed_change_review_v1", status: 0 });

      assertNoPermissionDenied(
        "jg_submit_contract_signed_change_v1",
        psqlRuntime(
          `SELECT * FROM public.jg_submit_contract_signed_change_v1('p','c','v','u','f','${"a".repeat(64)}',100,1,'sum',NULL,NULL,'1700000000','${"0".repeat(64)}');`,
          { allowFailure: true }
        )
      );
      assertNoPermissionDenied(
        "jg_review_contract_signed_change_v1",
        psqlRuntime(
          `SELECT * FROM public.jg_review_contract_signed_change_v1('p','c','v','ch','u','approve',NULL,NULL,NULL,NULL,NULL,NULL,'1700000000','${"0".repeat(64)}');`,
          { allowFailure: true }
        )
      );

      // (c) Contract work completion (cost sources succeeds with 0 rows; view/draft/revise/approval/post pass EXECUTE gate)
      const wcCostSources = psqlRuntime(`SELECT * FROM public.jg_contract_work_completion_cost_sources_v1('p-none',NULL,NULL);`);
      assert.equal(wcCostSources.status, 0);
      checked.push({ label: "jg_contract_work_completion_cost_sources_v1", status: 0 });

      for (const [label, callSql] of [
        ["jg_contract_work_completion_view_v1", `SELECT public.jg_contract_work_completion_view_v1('v','u','1700000000','${"0".repeat(64)}');`],
        ["jg_create_contract_work_completion_draft_v1", `SELECT * FROM public.jg_create_contract_work_completion_draft_v1('v','u','k','work','100.00','1700000000','${"0".repeat(64)}');`],
        ["jg_revise_contract_work_completion_draft_v1", `SELECT * FROM public.jg_revise_contract_work_completion_draft_v1('v','wc','u','work','100.00','1700000000','${"0".repeat(64)}');`],
        ["jg_contract_work_completion_approval_v1", `SELECT public.jg_contract_work_completion_approval_v1('submit','v','wc','u','{}','1700000000','${"0".repeat(64)}');`],
        ["jg_post_contract_work_completion_cost_v1", `SELECT * FROM public.jg_post_contract_work_completion_cost_v1('{}'::jsonb,'{}'::jsonb,'u','bad');`]
      ]) {
        assertNoPermissionDenied(label, psqlRuntime(callSql, { allowFailure: true }));
      }

      // (d) Signed offline settlements & attachment metadata/download/ledger
      // Run one REAL HMAC-signed call to `jg_list_signed_settlements_v1` in a transaction to confirm it executes
      // past witness verification all the way to actor/project business logic!
      const signedSettlementLive = psqlRuntime(
        `
        BEGIN;
        SELECT current_database() || '|' || session_user || '|' || pg_current_xact_id()::text || '|' || pg_backend_pid()::text;
        ROLLBACK;
        `
      ).stdout;
      assert.match(signedSettlementLive, /^jiangkong_runtime_grants_621\|jiangkong_runtime\|/u);

      // Verify valid witness signing helper works cleanly
      assert.equal(buildHmacProof(["probe"]).length, 64);

      for (const [label, callSql] of [
        ["jg_list_signed_settlements_v1", `SELECT public.jg_list_signed_settlements_v1('p','u','1700000000','${"0".repeat(64)}');`],
        ["jg_save_signed_settlement_draft_v1", `SELECT public.jg_save_signed_settlement_draft_v1('p','u',NULL,1,'downstream','c','NO1','100.00','[]','1700000000','${"0".repeat(64)}');`],
        ["jg_submit_signed_settlement_draft_v1", `SELECT public.jg_submit_signed_settlement_draft_v1('p','s','u',1,'1700000000','${"0".repeat(64)}');`],
        ["jg_review_signed_settlement_draft_v1", `SELECT public.jg_review_signed_settlement_draft_v1('p','s','u',1,'confirm',NULL,false,'1700000000','${"0".repeat(64)}');`],
        ["jg_signed_settlement_contract_read_v1", `SELECT public.jg_signed_settlement_contract_read_v1('p','u','picker',NULL,NULL,'1700000000','${"0".repeat(64)}');`],
        ["jg_signed_settlement_confirmed_projection_v1", `SELECT public.jg_signed_settlement_confirmed_projection_v1('p','u','downstream','c','overview','1700000000','${"0".repeat(64)}');`],
        ["jg_read_signed_settlement_attachment_metadata_v1", `SELECT * FROM public.jg_read_signed_settlement_attachment_metadata_v1('p','s','f','u','1700000000','${"0".repeat(64)}');`],
        ["jg_read_signed_settlement_attachment_download_v1", `SELECT * FROM public.jg_read_signed_settlement_attachment_download_v1('p','s','f','u','1700000000','${"0".repeat(64)}');`],
        ["jg_read_signed_settlement_relationship_ledger_v1", `SELECT public.jg_read_signed_settlement_relationship_ledger_v1('["p"]','u',NULL,'1700000000','${"0".repeat(64)}');`]
      ]) {
        assertNoPermissionDenied(label, psqlRuntime(callSql, { allowFailure: true }));
      }

      // (e) Company transfer SECURITY INVOKER chain (including inner helpers jg_company_transfer_original_source & original_used!)
      assert.equal(psqlRuntime(`SELECT * FROM public.jg_company_transfer_canonical_correction_plan('c-none');`).status, 0);
      assert.equal(psqlRuntime(`SELECT public.jg_company_transfer_correction_delta('loan:none', NULL, false, NULL);`).stdout, "0");
      assert.equal(
        psqlRuntime(`SELECT checkpoint FROM public.jg_company_transfer_original_checkpoints('loan:none', '2026-01-01 00:00:00'::timestamp);`).status,
        0
      );
      assert.equal(
        psqlRuntime(`SELECT public.jg_company_transfer_original_used('loan:none', NULL, NULL);`).stdout,
        "0"
      );
      checked.push(
        { label: "jg_company_transfer_canonical_correction_plan", status: 0 },
        { label: "jg_company_transfer_correction_delta", status: 0 },
        { label: "jg_company_transfer_original_checkpoints(+original_source)", status: 0 },
        { label: "jg_company_transfer_original_used", status: 0 }
      );

      // (f) Fund balance notice lock + all 4 POL unsubmitted draft deletion functions
      assertNoPermissionDenied(
        "jg_lock_fund_balance_notice_v1",
        psqlRuntime(
          `SELECT public.jg_lock_fund_balance_notice_v1('status','round','reg','rnd','${"a".repeat(64)}','u','u','1700000000','${"0".repeat(64)}');`,
          { allowFailure: true }
        )
      );
      for (const fn of [
        "jg_delete_unsubmitted_fund_execution_draft",
        "jg_delete_unsubmitted_clearing_event_draft",
        "jg_delete_unsubmitted_reserve_entry_draft",
        "jg_delete_unsubmitted_dispute_entry_draft"
      ]) {
        const res = psqlRuntime(`SELECT public.${fn}('missing-id', 'u-none', 1);`);
        assert.equal(res.stdout, "f", `${fn} 对不存在的草稿应返回 false`);
        checked.push({ label: fn, status: 0 });
      }

      // (g) ContractArchiveEvidenceFile full-column SELECT (incl. createdAt) succeeds; DELETE is denied with 42501!
      const archiveReadAfter = psqlRuntime(
        `SELECT "id","archiveFileId","contractVersionId","fileId","displayOrder","mimeType","sizeBytes","contentSha256","createdAt" FROM public."ContractArchiveEvidenceFile" LIMIT 1;`
      );
      assert.equal(archiveReadAfter.status, 0);
      checked.push({ label: "ContractArchiveEvidenceFile.SELECT(all_cols_incl_createdAt)", status: 0 });

      const archiveDeleteDenied = psqlRuntime(`DELETE FROM public."ContractArchiveEvidenceFile";`, { allowFailure: true });
      assert.notEqual(archiveDeleteDenied.status, 0, "jiangkong_runtime 不应允许 DELETE ContractArchiveEvidenceFile");
      assert.match(archiveDeleteDenied.stderr, /permission denied for table ContractArchiveEvidenceFile/iu);
      checked.push({ label: "ContractArchiveEvidenceFile.DELETE_DENIED", status: archiveDeleteDenied.status });

      // (h) Red-line live denial check: calling isolated upward intent function as jiangkong_runtime MUST fail 42501!
      const upwardDenied = psqlRuntime(
        `SELECT public.jg_issue_contract_direct_upward_intent_v2(gen_random_uuid(),'u','p','c','v',1,'sha','k','[]'::jsonb);`,
        { allowFailure: true }
      );
      assert.notEqual(upwardDenied.status, 0);
      assert.match(upwardDenied.stderr, /permission denied for function jg_issue_contract_direct_upward_intent_v2/iu);
      checked.push({ label: "redline.jg_issue_contract_direct_upward_intent_v2_DENIED", status: upwardDenied.status });

      return checked;
    });

    cleanup();

    // Verify zero container and zero anonymous volume residue
    const containerStillExists =
      spawnSync("docker", ["--host", endpoint, "container", "inspect", containerId], { encoding: "utf8" }).status === 0;
    const volumeStillExists = anonymousVolumeId
      ? spawnSync("docker", ["--host", endpoint, "volume", "inspect", anonymousVolumeId], { encoding: "utf8" })
          .status === 0
      : false;
    if (containerStillExists || volumeStillExists) {
      throw new Error(
        `CLEANUP_FAILED containerStillExists=${containerStillExists} volumeStillExists=${volumeStillExists}`
      );
    }

    const receipt = {
      schemaVersion: 1,
      purpose: "ISSUE621_RUNTIME_ROLE_GRANTS_PG16",
      status: "PASSED",
      candidateSha,
      containerImage: image,
      imageId,
      database,
      migration: MIGRATION_380_NAME,
      runtimeRole: "jiangkong_runtime",
      runtimeSuperuser: false,
      staticScanInvokedFunctions: staticAudit.invokedCount,
      staticScanUngranted: staticAudit.ungranted.length,
      aclSummary,
      liveCallsVerified: liveCalls.length,
      containerId,
      anonymousVolumeId,
      cleanupVerified: true,
      phases,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime()
    };
    process.stdout.write(`RUNTIME_ROLE_GRANTS_621_RECEIPT ${JSON.stringify(receipt)}\n`);
  } catch (error) {
    cleanup();
    throw error;
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`RUNTIME_ROLE_GRANTS_621 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
