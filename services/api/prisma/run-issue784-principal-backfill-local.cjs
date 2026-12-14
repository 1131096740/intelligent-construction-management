#!/usr/bin/env node
"use strict";

/**
 * Isolated disposable local PostgreSQL 16 verification runner for Issue #784:
 *   - Provisions PostgreSQL 16 through #395 with non-superuser `jiangkong_runtime`
 *     and `jiangkong_backup_reader`, seeds pre-#396 legacy RegisteredFundAdvanceReceipt
 *     rows, and applies Migration #396 verbatim as DB owner `jiangkong`.
 *   - Runs `src/database/issue784-principal-repayment-backfill.http.pg.spec.ts` with
 *     NestJS connected strictly as non-superuser `jiangkong_runtime`.
 *   - Strictly removes temporary container and anonymous volume via
 *     `docker rm --force --volumes <containerId>` and verifies zero residue.
 */

const { spawnSync } = require("node:child_process");
const { randomBytes, randomUUID } = require("node:crypto");
const { mkdtempSync, readdirSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { createCommandRuntime } = require("./money-bigint-runner-runtime.cjs");
const { CI_DYNAMIC_MIGRATION_LABEL, createCiDynamicMigrationFixture } = require("./local-staged-ci-dynamic.cjs");
const { renderTask398FileGuardGrant } = require("./contract-bank-runtime-fixture.cjs");

const root = path.resolve(__dirname, "../../..");
const apiRoot = path.join(root, "services", "api");
const migrationsRoot = path.join(__dirname, "migrations");
const prismaBin = path.join(apiRoot, "node_modules", ".bin", "prisma");
const jestBin = path.join(apiRoot, "node_modules", ".bin", "jest");
const image = "postgres:16";
const database = "jiangkong_payment_execution_concurrency";
const specFile = "src/database/issue784-principal-repayment-backfill.http.pg.spec.ts";
const INSTALLER_GATE = "20261118221000_contract_legacy_guard_relation_namespace";
const MIGRATION_385 = "20261210160000_historical_receipts_and_non_operating_income";
const MIGRATION_396 = "20261214150000_principal_repayment_backfill_and_rolling_ledger";

const ARCHIVE_INSTALLER_ONLY = new Set([
  "20261118221000_contract_legacy_guard_relation_namespace",
  "20261118222000_contract_outside_non_operating_assignment_lock",
  "20261118223000_contract_normal_generated_archive_assignment_lock",
  "20261118224000_contract_normal_archive_voucher_check",
  "20261118225000_contract_upward_draft_original_voucher_check",
  "20261119000500_contract_outside_archive_evidence_voucher_check",
  "20261119000600_company_transfer_ordinary_loan_repayment_check",
  "20261119000700_company_transfer_ordinary_loan_repayment_approval",
  "20261118230000_registered_payment_voucher_fixed_binding",
  "20261118231000_registered_payment_voucher_fixed_read",
  "20261118232000_general_procurement_archive_fixed_binding",
  "20261118233000_legacy_procurement_expense_voucher_fixed_binding",
  "20261118234000_project_business_scope_archive_role",
  "20261118235000_project_scope_initial_contract_draft",
  "20261118235500_project_scope_legacy_review_status",
  "20261118235900_contract_outside_original_pair_voucher_check",
  "20261119003500_fund_balance_correction_controlled_round",
  "20261119003600_fund_balance_notice_lock",
  "20261119003700_company_transfer_ordinary_loan_payout_checkpoints",
  "20261119003800_company_transfer_ordinary_loan_multi_witness",
  "20261119004200_signed_settlement_file_archive_manifest",
  "20261119004400_signed_settlement_attachment_metadata",
  "20261119004500_signed_settlement_attachment_download",
  "20261119004700_contract_signed_change_submit",
  "20261119004800_contract_signed_change_review_entry",
  "20261119004900_signed_settlement_draft_save",
  "20261119005000_ordinary_contract_tax_entry",
  "20261119005100_contract_work_completion",
  "20261119005200_signed_settlement_draft_submit",
  "20261119005300_signed_settlement_draft_review",
  "20261119005400_contract_work_completion_approval",
  "20261119005500_signed_settlement_workbench_list",
  "20261119005600_signed_settlement_confirmed_projection",
  "20261119005700_contract_work_completion_view",
  "20261119005800_contract_work_completion_cost",
  "20261119005900_signed_settlement_contract_read",
  "20261119006000_contract_work_completion_cost_posting",
  "20261119006300_signed_settlement_relationship_ledger",
  "20261119006400_contract_work_completion_original_subject",
  "20261119006500_contract_work_completion_revision",
  "20261119007000_signed_settlement_payment_basis",
  "20261119007500_signed_change_and_settlement_attachment_file_binding",
  "20261128000000_text_agreement_direct_payment",
  "20261129001000_contract_upward_archive_verifier_pin_forward",
  "20261129003000_historical_signed_settlement_continuation",
  "20261129019000_signed_settlement_exact_operating_cost",
  "20261130010000_registered_payment_voucher_runtime_v2",
  "20261206000000_contract_rich_html_pdf_archive_v1",
  "20261208120000_signed_settlement_payment_basis_comprehensive_roles"
]);

const runId = randomUUID();
const containerName = `jiangkong-issue784-${runId}`;
const ownerPassword = randomUUID();
const runtimePassword = randomUUID();
const backupPassword = randomUUID();
const ledgerWriteSecret = `secret-${randomUUID()}`;
const temporaryRoot = mkdtempSync(path.join(tmpdir(), "issue784-pg16-"));
const fileStorageRoot = path.join(temporaryRoot, "files");
let containerId;
let anonymousVolumeId;
let endpoint;
let cleanedUp = false;

function redact(text) {
  return String(text ?? "")
    .replaceAll(ownerPassword, "[redacted]")
    .replaceAll(runtimePassword, "[redacted]")
    .replaceAll(backupPassword, "[redacted]")
    .replaceAll(ledgerWriteSecret, "[redacted]");
}

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input, cwd = root } = {}) {
  const result = spawnSync(bin, args, {
    cwd,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input })
  });
  const output = redact(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  if (!quiet || result.status !== 0) process.stdout.write(output);
  if (result.error || result.status !== 0) {
    throw new Error(`ISSUE784_PG16 命令失败：${bin} ${args[0]}`);
  }
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);

function psqlOwner(sql) {
  return docker(
    ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "-f", "-"],
    { quiet: true, input: sql }
  );
}

function cleanup() {
  if (cleanedUp) return;
  cleanedUp = true;
  if (containerId && /^[a-f0-9]{64}$/u.test(containerId)) {
    try {
      docker(["rm", "--force", "--volumes", containerId], { quiet: true });
    } catch {}
  }
  try {
    rmSync(temporaryRoot, { recursive: true, force: true });
  } catch {}
}

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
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
  const phase = async (name, run) => {
    const at = Date.now();
    const value = await run();
    phases.push({ name, durationMs: Date.now() - at });
    return value;
  };

  try {
    containerId = docker(
      [
        "run",
        "--detach",
        "--rm",
        "--pull=never",
        "--name",
        containerName,
        "--label",
        `${CI_DYNAMIC_MIGRATION_LABEL}=${runId}`,
        "--publish",
        "127.0.0.1::5432",
        "--env",
        "POSTGRES_USER=jiangkong",
        "--env",
        `POSTGRES_PASSWORD=${ownerPassword}`,
        "--env",
        `POSTGRES_DB=${database}`,
        image
      ],
      { quiet: true }
    ).stdout;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("一次性容器标识无效");
    anonymousVolumeId = docker(
      ["inspect", "--format", "{{range .Mounts}}{{if eq .Type \"volume\"}}{{.Name}}{{end}}{{end}}", containerId],
      { quiet: true }
    ).stdout;

    let port;
    for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
      port = /^127\.0\.0\.1:(\d+)$/u.exec(docker(["port", containerId, "5432/tcp"], { quiet: true }).stdout)?.[1];
      if (!port) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!port) throw new Error("数据库必须仅监听本机回环地址");

    await phase("postgres-ready", async () => {
      for (let i = 0; i < 60; i += 1) {
        const probe = spawnSync(
          "docker",
          ["--host", endpoint, "exec", containerId, "pg_isready", "-h", "127.0.0.1", "-U", "jiangkong", "-d", database],
          { encoding: "utf8" }
        );
        if (probe.status === 0) return;
        await new Promise((resolve) => setTimeout(resolve, 250));
      }
      throw new Error("PostgreSQL 16 启动超时");
    });

    const ownerDatabaseUrl = `postgresql://jiangkong:${ownerPassword}@127.0.0.1:${port}/${database}`;
    const baseEnv = {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: ownerDatabaseUrl,
      CHECKPOINT_DISABLE: "1"
    };

    await phase("prisma-generate", () =>
      command(prismaBin, ["generate"], baseEnv, { quiet: true, cwd: apiRoot })
    );

    const { command: stagedCommand } = createCommandRuntime({ defaultCwd: root });
    const migration = createCiDynamicMigrationFixture({
      ciFixture: "DYNAMIC_PAYMENT_EXECUTION_V1",
      container: { id: containerId, name: containerName, runId },
      databaseNames: [database],
      temporaryRoot: mkdtempSync(path.join(temporaryRoot, "staged-migrations-")),
      dockerCommand: (args, options) => stagedCommand("docker", ["--host", endpoint, ...args], { ...options, env: process.env }),
      deploy({ databaseUrl, runtimeEnv, schemaPath }) {
        const handle = migration.getStagedSetupHandle(database);
        const url = new URL(databaseUrl);
        if (handle?.setup?.appOid && !url.searchParams.get("options")) {
          url.searchParams.set("options", `-c app.contract_archive_v2_application_role_oid=${handle.setup.appOid}`);
        }
        const args = ["migrate", "deploy"];
        if (schemaPath) args.push("--schema", schemaPath);
        return {
          stdout: command(prismaBin, args, { ...runtimeEnv, DATABASE_URL: url.toString() }, { quiet: true, timeout: 300_000, cwd: apiRoot }).stdout
        };
      }
    });

    await phase("migrate-staged-prefix", async () => {
      try {
        await migration.migrate({ databaseUrl: ownerDatabaseUrl, runtimeEnv: baseEnv });
      } catch (error) {
        let failed = "";
        try {
          failed = docker(
            [
              "exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database,
              "-c", `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;`
            ],
            { quiet: true }
          ).stdout;
        } catch {
          throw error;
        }
        if (failed !== INSTALLER_GATE) throw error;
      }
    });

    const runtimeRole = "jiangkong_runtime";
    const backupRole = "jiangkong_backup_reader";
    const runtimeDatabaseUrl = `postgresql://${runtimeRole}:${runtimePassword}@127.0.0.1:${port}/${database}`;

    const allMigrations = readdirSync(migrationsRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b, "en"));
    const gateIdx = allMigrations.indexOf(INSTALLER_GATE);
    const m385Idx = allMigrations.indexOf(MIGRATION_385);
    const m396Idx = allMigrations.indexOf(MIGRATION_396);
    if (gateIdx < 0 || m385Idx < 0 || m396Idx < 0) throw new Error("Missing gate or migration #385/#396");

    const tailBefore385 = allMigrations.slice(gateIdx, m385Idx);
    await phase("apply-tail-migrations-through-384", () => {
      for (const name of tailBefore385) {
        if (ARCHIVE_INSTALLER_ONLY.has(name)) continue;
        let sql = readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8");
        if (name === "20261129013000_expense_public_cash_voucher") {
          const installIdx = sql.indexOf("DO $install$");
          if (installIdx > 0) sql = `${sql.slice(0, installIdx)}\nCOMMIT;\n`;
        }
        psqlOwner(sql);
      }
    });

    await phase("provision-runtime-and-backup-roles", () => {
      psqlOwner(`
BEGIN;
CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${runtimePassword}';
CREATE ROLE ${backupRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${backupPassword}';
GRANT CONNECT ON DATABASE ${database} TO ${runtimeRole}, ${backupRole};
GRANT USAGE ON SCHEMA public TO ${runtimeRole}, ${backupRole};
GRANT INSERT ("fileId") ON public."HandwrittenSignatureVersion" TO ${runtimeRole};
${renderTask398FileGuardGrant().replaceAll("jg_task01_runtime", runtimeRole)}
COMMIT;
`);
      const task16Sql = [
        "registered-funding.sql",
        "registered-history-revision.sql",
        "registered-write-authority.sql",
        "registered-canonical-proof.sql",
        "registered-intercompany.sql",
        "registered-voucher.sql"
      ]
        .map((file) => readFileSync(path.join(__dirname, "prepared/task16", file), "utf8"))
        .join("\n");
      const ownerSettlementMigration = readFileSync(
        path.join(migrationsRoot, "20261118185000_project_owner_settlement_voucher_binding", "migration.sql"),
        "utf8"
      );
      const ownerSettlementWrapSql = ownerSettlementMigration.slice(
        ownerSettlementMigration.indexOf("DO $registry$"),
        ownerSettlementMigration.indexOf("$registry$;") + "$registry$;".length
      );
      psqlOwner(`
BEGIN;
SET LOCAL jg.task16_runtime_role='${runtimeRole}';
DROP FUNCTION public.jg_file_business_binding_columns();
ALTER FUNCTION public.jg_file_business_binding_columns_before_owner_settlement() RENAME TO jg_file_business_binding_columns;
${task16Sql}
REVOKE ALL ON FUNCTION public.jg_file_business_binding_columns() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.jg_file_business_binding_columns() TO ${runtimeRole};
${ownerSettlementWrapSql}
COMMIT;
`);
      const task27Full = readFileSync(path.join(__dirname, "prepared/task27/registered-principal-return-runtime.sql"), "utf8");
      const task27FunctionsAndTriggers = task27Full.slice(0, task27Full.indexOf("DO $$"));
      psqlOwner(`
BEGIN;
${task27FunctionsAndTriggers}
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeRole};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtimeRole};
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${backupRole};

REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."RegisteredFundAdvanceReceipt" FROM ${runtimeRole};
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE public."RegisteredFundCompanyOwnedReceipt" FROM ${runtimeRole};
REVOKE DELETE, TRUNCATE ON TABLE public."ProjectCashReturnRegistration" FROM ${runtimeRole};
REVOKE ALL ON TABLE public."OperatingLedgerWriteSecret", public."OperatingLedgerWriteContext" FROM ${runtimeRole}, ${backupRole};
REVOKE ALL ON TABLE public.jg_expense_public_cash_voucher_witness FROM ${runtimeRole}, ${backupRole};
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."OperatingFact", public."OperatingImpactEntry" FROM ${runtimeRole};

GRANT USAGE ON TYPE public."OperatingLedgerFactWritePayload", public."OperatingLedgerImpactWritePayload",
  public."OperatingLedgerFactWritePayloadV2", public."OperatingLedgerImpactWritePayloadV2" TO ${runtimeRole};
GRANT EXECUTE ON FUNCTION
  public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload", text, text),
  public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload", text, text),
  public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2", text, text),
  public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2", text, text),
  public."jg_registered_fund_source_ownership"(text[]),
  public."jg_registered_fund_verified_own_candidates"(text),
  public."jg_open_principal_return_approval"(text, text, text, jsonb)
  TO ${runtimeRole};
INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
  VALUES (1, public.crypt('${ledgerWriteSecret}', public.gen_salt('bf')))
  ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash";
COMMIT;
`);
      docker(["cp", path.join(__dirname, "general-procurement-runtime-grants.sql"), `${containerId}:/tmp/runtime-grants.sql`], { quiet: true });
      docker(["exec", "--env", `OPERATING_LEDGER_RUNTIME_ROLE=${runtimeRole}`, containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "--file=/tmp/runtime-grants.sql"], { quiet: true });
      docker(["cp", path.join(__dirname, "payment-financial-runtime-grants.sql"), `${containerId}:/tmp/payment-financial-grants.sql`], { quiet: true });
      docker(["exec", "--env", `OPERATING_LEDGER_RUNTIME_ROLE=${runtimeRole}`, containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "--file=/tmp/payment-financial-grants.sql"], { quiet: true });
    });

    const tailFrom385To395 = allMigrations.slice(m385Idx, m396Idx);
    await phase("apply-migrations-385-through-395", () => {
      for (const name of tailFrom385To395) {
        const sql = readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8");
        psqlOwner(sql);
      }
    });

    // Seed pre-#396 legacy RegisteredFundAdvanceReceipt rows to verify #396 backfill + backward compatibility
    const legacySeedIds = {
      userId: randomUUID(),
      companyId: randomUUID(),
      projectId: randomUUID(),
      accountId: randomUUID(),
      openingRegId: randomUUID(),
      personAdvanceId: randomUUID(),
      unknownFullAdvanceId: randomUUID()
    };

    await phase("seed-pre-396-legacy-advances", () => {
      psqlOwner(`
BEGIN;
INSERT INTO public."User" ("id", "name", "phone", "passwordHash", "mustChangePassword", "isActive", "updatedAt")
VALUES ('${legacySeedIds.userId}', '存量验证用户784', '13900007841', 'legacy-placeholder-hash', false, true, now());

INSERT INTO public."CompanyEntity" ("id", "name", "currentVersionNo", "dataStatus", "isActive", "updatedAt")
VALUES ('${legacySeedIds.companyId}', '784存量我方公司', 1, 'complete', true, now());

INSERT INTO public."Project" ("id", "code", "name", "isActive", "updatedAt")
VALUES ('${legacySeedIds.projectId}', 'XM-LEGACY-784', '784存量垫资兼容项目', true, now());

INSERT INTO public."RegisteredFundAccount" ("id", "scopeKey", "kind", "companyEntityId", "writeRevision")
VALUES ('${legacySeedIds.accountId}', 'company:${legacySeedIds.companyId}', 'company', '${legacySeedIds.companyId}', 1);

INSERT INTO public."FundAccountBalanceRegistration" (
  "id", "accountId", "version", "kind", "status", "balanceYuan", "asOfDate",
  "evidenceReference", "reconciliationNote", "reason", "idempotencyKey", "payloadFingerprint",
  "createdByUserId", "confirmedByUserId", "confirmedAt"
) VALUES (
  '${legacySeedIds.openingRegId}', '${legacySeedIds.accountId}', 1, 'opening', 'confirmed', 50000.0000, '2026-12-07',
  '784存量期初', '784存量期初', '784存量期初', '${randomUUID()}', '${"a".repeat(64)}',
  '${legacySeedIds.userId}', '${legacySeedIds.userId}', now()
);

INSERT INTO public."FundAccountSourceBatch" (
  "id", "registrationId", "lineNo", "amountYuan", "sourceStatus", "sourceName", "projectStatus", "projectId"
) VALUES (
  '${randomUUID()}', '${legacySeedIds.openingRegId}', 1, 50000.0000, 'known', '784存量期初资金', 'company_daily', NULL
);

INSERT INTO public."RegisteredFundAdvanceReceipt" (
  "id", "code", "status", "openingTreatment", "anchorAsOfDate", "revision",
  "accountId", "contributorKind", "contributorId", "contributorNameSnapshot",
  "projectId", "amountYuan", "historicalRepaymentStatus", "historicalRepaidYuan",
  "receivedOn", "evidenceReference", "createdByUserId", "confirmedAt", "confirmedByUserId",
  "idempotencyKey", "payloadFingerprint"
) VALUES (
  '${legacySeedIds.personAdvanceId}', 'DZJK-20261201-901', 'confirmed', 'included_in_opening', '2026-12-07', 1,
  '${legacySeedIds.accountId}', 'person', '${randomUUID()}', '存量　林总',
  '${legacySeedIds.projectId}', 1000.0000, 'partial', 400.0000,
  '2026-12-01', '存量部分已还垫资', '${legacySeedIds.userId}', now(), '${legacySeedIds.userId}',
  '${randomUUID()}', '${"b".repeat(64)}'
);

INSERT INTO public."RegisteredFundAdvanceReceipt" (
  "id", "code", "status", "openingTreatment", "anchorAsOfDate", "revision",
  "accountId", "contributorKind", "contributorId", "contributorNameSnapshot",
  "projectId", "amountYuan", "historicalRepaymentStatus", "historicalRepaidYuan",
  "receivedOn", "evidenceReference", "createdByUserId", "confirmedAt", "confirmedByUserId",
  "idempotencyKey", "payloadFingerprint"
) VALUES (
  '${legacySeedIds.unknownFullAdvanceId}', 'DZJK-20261201-902', 'confirmed', 'included_in_opening', '2026-12-07', 1,
  '${legacySeedIds.accountId}', 'unknown', NULL, NULL,
  '${legacySeedIds.projectId}', 500.0000, 'full', 500.0000,
  '2026-12-01', '存量未知全额已还垫资', '${legacySeedIds.userId}', now(), '${legacySeedIds.userId}',
  '${randomUUID()}', '${"c".repeat(64)}'
);
COMMIT;
`);
    });

    await phase("apply-migration-396-verbatim", () => {
      const m396Sql = readFileSync(path.join(migrationsRoot, MIGRATION_396, "migration.sql"), "utf8");
      psqlOwner(m396Sql);
    });

    const testEnv = {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: runtimeDatabaseUrl,
      ISSUE784_OWNER_URL: ownerDatabaseUrl,
      ISSUE784_PG16_RUN: "1",
      ISSUE784_LEGACY_SEED_JSON: JSON.stringify(legacySeedIds),
      OPERATING_LEDGER_DB_WRITE_SECRET: ledgerWriteSecret,
      JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
      FILE_STORAGE_DRIVER: "local",
      FILE_STORAGE_ROOT: fileStorageRoot,
      APPROVAL_SMS_ENABLED: "false",
      SMS_ENABLED: "false"
    };

    await phase("http-pg16-spec", () =>
      command(jestBin, ["--runInBand", "--runTestsByPath", specFile], testEnv, {
        timeout: 300_000,
        cwd: apiRoot
      })
    );

    cleanup();

    const containerStillExists =
      spawnSync("docker", ["--host", endpoint, "container", "inspect", containerId], { encoding: "utf8" }).status === 0;
    const volumeStillExists = anonymousVolumeId
      ? spawnSync("docker", ["--host", endpoint, "volume", "inspect", anonymousVolumeId], { encoding: "utf8" }).status === 0
      : false;
    if (containerStillExists || volumeStillExists) {
      throw new Error(`CLEANUP_FAILED containerStillExists=${containerStillExists} volumeStillExists=${volumeStillExists}`);
    }

    const receipt = {
      schemaVersion: 1,
      purpose: "ISSUE_784_PRINCIPAL_REPAYMENT_BACKFILL_T1",
      status: "PASSED",
      candidateSha,
      containerImage: image,
      imageId,
      database,
      terminalMigration: MIGRATION_396,
      runtimeRole,
      runtimeSuperuser: false,
      containerId,
      anonymousVolumeId,
      cleanupVerified: true,
      phases,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime()
    };
    process.stdout.write(`ISSUE784_PG16_RECEIPT ${JSON.stringify(receipt)}\n`);
  } catch (error) {
    cleanup();
    throw error;
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`ISSUE784_PG16 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
