#!/usr/bin/env node
"use strict";

// Real PostgreSQL 16 (non-superuser jg_task01_runtime) verification for Issue #704
// (Migration #387: operational payment & employee loan included_in_opening).
// Strictly follows docs/runbooks/local-development-docker-cleanup.md.
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readdirSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { createCommandRuntime } = require("./money-bigint-runner-runtime.cjs");
const { CI_DYNAMIC_MIGRATION_LABEL, createCiDynamicMigrationFixture } = require("./local-staged-ci-dynamic.cjs");
const { renderTask398FileGuardGrant } = require("./contract-bank-runtime-fixture.cjs");

const root = path.resolve(__dirname, "../../..");
const migrationsRoot = path.join(__dirname, "migrations");
const image = "postgres:16";
const database = "jiangkong_payment_execution_concurrency";
const specFile = "src/database/issue704-operational-payment-opening.http.pg.spec.ts";
const TERMINAL_MIGRATION = "20261211010000_operational_payment_and_loan_opening_treatment";
const INSTALLER_GATE = "20261118221000_contract_legacy_guard_relation_namespace";

const ARCHIVE_INSTALLER_ONLY = new Set([
  "20261118221000_contract_legacy_guard_relation_namespace",
  "20261118222000_contract_outside_non_operating_assignment_lock",
  "20261118223000_contract_normal_generated_archive_assignment_lock",
  "20261118224000_contract_normal_archive_voucher_check",
  "20261118225000_contract_upward_draft_original_voucher_check",
  "20261118230000_registered_payment_voucher_fixed_binding",
  "20261118231000_registered_payment_voucher_fixed_read",
  "20261118232000_general_procurement_archive_fixed_binding",
  "20261118233000_legacy_procurement_expense_voucher_fixed_binding",
  "20261118234000_project_business_scope_archive_role",
  "20261118235000_project_scope_initial_contract_draft",
  "20261118235500_project_scope_legacy_review_status",
  "20261118235900_contract_outside_original_pair_voucher_check",
  "20261119000500_contract_outside_archive_evidence_voucher_check",
  "20261119000600_company_transfer_ordinary_loan_repayment_check",
  "20261119000700_company_transfer_ordinary_loan_repayment_approval",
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
  "20261208120000_signed_settlement_payment_basis_comprehensive_roles",
  "20261210150000_legacy_procurement_v1_unlock",
  "20261210170000_operating_projection_watermark_and_storage_tuning"
]);

const runId = randomUUID();
const containerName = `jiangkong-issue704-${runId}`;
const ownerPassword = randomUUID();
const runtimePassword = randomUUID();
const ledgerWriteSecret = `secret-${randomUUID()}`;
const temporaryRoot = mkdtempSync(path.join(tmpdir(), "issue704-pg16-"));
const fileStorageRoot = path.join(temporaryRoot, "files");
let containerId;
let anonymousVolumeId;
let endpoint;
let cleanedUp = false;

function redact(text) {
  return String(text ?? "")
    .replaceAll(ownerPassword, "[redacted]")
    .replaceAll(runtimePassword, "[redacted]")
    .replaceAll(ledgerWriteSecret, "[redacted]");
}

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input } = {}) {
  const result = spawnSync(bin, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input })
  });
  const output = redact(`${result.stdout ?? ""}${result.stderr ?? ""}`);
  if (!quiet || result.status !== 0) process.stdout.write(output);
  if (result.error || result.status !== 0) {
    throw new Error(`ISSUE704_PG16 命令失败：${bin} ${args[0]}`);
  }
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);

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

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    cleanup();
    process.exit(130);
  });
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("禁止生产执行");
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
    const baseEnv = {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: ownerDatabaseUrl,
      CHECKPOINT_DISABLE: "1"
    };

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
        const args = ["--filter", "@jiangkong/api", "exec", "prisma", "migrate", "deploy"];
        if (schemaPath) args.push("--schema", schemaPath);
        return {
          stdout: command("pnpm", args, { ...runtimeEnv, DATABASE_URL: url.toString() }, { quiet: true, timeout: 300_000 }).stdout
        };
      }
    });

    let fullStaged = false;
    await phase("migrate-staged-prefix", async () => {
      try {
        await migration.migrate({ databaseUrl: ownerDatabaseUrl, runtimeEnv: baseEnv });
        fullStaged = true;
      } catch (error) {
        const failed = docker(
          [
            "exec",
            containerId,
            "psql",
            "-X",
            "-A",
            "-t",
            "-U",
            "jiangkong",
            "-d",
            database,
            "-c",
            `SELECT migration_name FROM _prisma_migrations WHERE finished_at IS NULL AND rolled_back_at IS NULL;`
          ],
          { quiet: true }
        ).stdout;
        if (failed !== INSTALLER_GATE) throw error;
      }
    });

    const tailApplied = [];
    if (!fullStaged) {
      const allMigrations = readdirSync(migrationsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort((a, b) => a.localeCompare(b, "en"));
      const gateIdx = allMigrations.indexOf(INSTALLER_GATE);
      const tail = allMigrations.slice(gateIdx);
      await phase("apply-tail-migrations-through-387", () => {
        for (const name of tail) {
          if (ARCHIVE_INSTALLER_ONLY.has(name)) continue;
          let sql = readFileSync(path.join(migrationsRoot, name, "migration.sql"), "utf8");
          if (name === "20261129013000_expense_public_cash_voucher") {
            const installIdx = sql.indexOf("DO $install$");
            if (installIdx > 0) sql = `${sql.slice(0, installIdx)}\nCOMMIT;\n`;
          }
          if (name === "20261209230000_runtime_role_missing_function_and_archive_grants") {
            continue;
          }
          try {
            docker(
              ["exec", "-i", containerId, "psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "-f", "-"],
              { quiet: true, input: sql }
            );
            tailApplied.push(name);
          } catch (error) {
            throw new Error(`尾部迁移失败 ${name}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      });
      if (tailApplied.at(-1) !== TERMINAL_MIGRATION) {
        throw new Error(`终点迁移未应用：last=${tailApplied.at(-1)}`);
      }
    }

    const runtimeRole = "jg_task01_runtime";
    const runtimeDatabaseUrl = `postgresql://${runtimeRole}:${runtimePassword}@127.0.0.1:${port}/${database}`;
    await phase("provision-runtime-role", () => {
      docker(["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database], {
        quiet: true,
        input: `
BEGIN;
CREATE ROLE ${runtimeRole} LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS PASSWORD '${runtimePassword}';
GRANT CONNECT ON DATABASE ${database} TO ${runtimeRole};
GRANT USAGE ON SCHEMA public TO ${runtimeRole};
GRANT INSERT ("fileId") ON public."HandwrittenSignatureVersion" TO ${runtimeRole};
${renderTask398FileGuardGrant()}
COMMIT;
`
      });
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
      docker(["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database], {
        quiet: true,
        input: `
BEGIN;
SET LOCAL jg.task16_runtime_role='${runtimeRole}';
DROP FUNCTION public.jg_file_business_binding_columns();
ALTER FUNCTION public.jg_file_business_binding_columns_before_owner_settlement() RENAME TO jg_file_business_binding_columns;
${task16Sql}
REVOKE ALL ON FUNCTION public.jg_file_business_binding_columns() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.jg_file_business_binding_columns() TO ${runtimeRole};
${ownerSettlementWrapSql}
COMMIT;
`
      });
      docker(["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database], {
        quiet: true,
        input: `
BEGIN;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${runtimeRole};
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${runtimeRole};
REVOKE ALL ON TABLE public."OperatingLedgerWriteSecret", public."OperatingLedgerWriteContext" FROM ${runtimeRole};
REVOKE ALL ON TABLE public.jg_expense_public_cash_voucher_witness FROM ${runtimeRole};
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public."OperatingFact", public."OperatingImpactEntry" FROM ${runtimeRole};
GRANT USAGE ON TYPE public."OperatingLedgerFactWritePayload", public."OperatingLedgerImpactWritePayload",
  public."OperatingLedgerFactWritePayloadV2", public."OperatingLedgerImpactWritePayloadV2" TO ${runtimeRole};
GRANT EXECUTE ON FUNCTION
  public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayload", text, text),
  public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayload", text, text),
  public."appendOperatingFactThroughService"(public."OperatingLedgerFactWritePayloadV2", text, text),
  public."appendOperatingImpactThroughService"(public."OperatingLedgerImpactWritePayloadV2", text, text)
  TO ${runtimeRole};
INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash")
  VALUES (1, public.crypt('${ledgerWriteSecret}', public.gen_salt('bf')))
  ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash";
COMMIT;
`
      });
      docker(["cp", path.join(__dirname, "general-procurement-runtime-grants.sql"), `${containerId}:/tmp/runtime-grants.sql`], { quiet: true });
      docker(
        ["exec", "--env", `OPERATING_LEDGER_RUNTIME_ROLE=${runtimeRole}`, containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "--file=/tmp/runtime-grants.sql"],
        { quiet: true }
      );
      docker(["cp", path.join(__dirname, "payment-financial-runtime-grants.sql"), `${containerId}:/tmp/payment-financial-grants.sql`], { quiet: true });
      docker(
        ["exec", "--env", `OPERATING_LEDGER_RUNTIME_ROLE=${runtimeRole}`, containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database, "--file=/tmp/payment-financial-grants.sql"],
        { quiet: true }
      );
    });

    const testEnv = {
      ...process.env,
      NODE_ENV: "test",
      DATABASE_URL: runtimeDatabaseUrl,
      ISSUE704_OWNER_URL: ownerDatabaseUrl,
      ISSUE704_OPERATIONAL_OPENING_PG16_RUN: "1",
      OPERATING_LEDGER_DB_WRITE_SECRET: ledgerWriteSecret,
      FILE_STORAGE_DRIVER: "local",
      FILE_STORAGE_ROOT: fileStorageRoot,
      APPROVAL_SMS_ENABLED: "false",
      SMS_ENABLED: "false"
    };

    await phase("http-pg16-spec", () =>
      command(
        "pnpm",
        ["--filter", "@jiangkong/api", "exec", "jest", "--runInBand", "--runTestsByPath", specFile],
        testEnv,
        { timeout: 300_000 }
      )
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
      purpose: "ISSUE704_OPERATIONAL_PAYMENT_OPENING_T1",
      status: "PASSED",
      candidateSha,
      containerImage: image,
      imageId,
      database,
      terminalMigration: TERMINAL_MIGRATION,
      tailAppliedCount: tailApplied.length,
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
    process.stdout.write(`ISSUE704_PG16_RECEIPT ${JSON.stringify(receipt)}\n`);
  } catch (error) {
    cleanup();
    throw error;
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`ISSUE704_PG16 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
