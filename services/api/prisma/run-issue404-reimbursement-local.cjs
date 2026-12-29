#!/usr/bin/env node
"use strict";

// #404 real PostgreSQL 16 verification for multi-category reimbursement and
// employee advance reimbursement linked to an actual purchase batch. Creates only its own disposable container on 127.0.0.1, builds the
// schema from prisma/schema.prisma with `prisma db push` (no migration replay),
// then installs the migration's enforcement section (constraints/triggers) so
// database-level overpayment and correction guards are real. It never contacts
// production, real data, or an external payment provider.
const { randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const image = "postgres:16";
const database = "jiangkong_issue404";
const specFile = "src/database/issue404-reimbursement.pg.spec.ts";
const migrationFile = path.join(root, "services/api/prisma/migrations/20261124010000_expense_claim_line_quantity/migration.sql");
const batchMigrationFile = path.join(root, "services/api/prisma/migrations/20261123220000_actual_purchase_batch/migration.sql");
const sourceOwnershipFile = path.join(root, "services/api/prisma/migrations/20261118190000_registered_project_advance_funding/migration.sql");
const operationalConservationFile = path.join(root, "services/api/prisma/migrations/20261218020000_phase2_auto_pool_cross_project/migration.sql");
const runId = randomUUID();
const containerName = `jiangkong-issue404-line-ae-${runId}`;
const password = randomUUID();
const temporaryRoot = mkdtempSync(path.join(tmpdir(), "issue404-reimbursement-"));
let containerId;
let endpoint;

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input } = {}) {
  const result = spawnSync(bin, args, { cwd: root, env, encoding: "utf8", timeout, maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input }) });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.replaceAll(password, "[redacted]");
  if (!quiet || result.status !== 0) process.stdout.write(output);
  if (result.error || result.status !== 0) throw new Error(`ISSUE404_REIMBURSEMENT 命令失败：${bin} ${args[0]}`);
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}
const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);

function enforcementSection(file, label) {
  const sql = readFileSync(file, "utf8");
  const marker = "-- ENFORCEMENT-BEGIN";
  const index = sql.indexOf(marker);
  if (index < 0) throw new Error(`${label} 迁移缺少 ENFORCEMENT-BEGIN 段`);
  return `-- ${label}\n${sql.slice(index)}`;
}

function operationalConservationSql() {
  const ownershipSource = readFileSync(sourceOwnershipFile, "utf8");
  const ownershipStart = ownershipSource.indexOf('CREATE FUNCTION public."jg_registered_fund_source_ownership"');
  const ownershipEnd = ownershipSource.indexOf('CREATE FUNCTION public."jg_registered_fund_verified_own_candidates"');
  if (ownershipStart < 0 || ownershipEnd <= ownershipStart) throw new Error("缺少资金来源归属血缘函数定义");
  const sql = readFileSync(operationalConservationFile, "utf8");
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.jg_registered_operational_payment_conservation()");
  const end = sql.indexOf("-- 2. Offline paid backfill payment conservation trigger");
  if (start < 0 || end <= start) throw new Error("缺少登记资金账户实付守恒触发器定义");
  return `${ownershipSource.slice(ownershipStart, ownershipEnd)}
${sql.slice(start, end)}
CREATE CONSTRAINT TRIGGER "RegisteredOperationalPayment_conservation"
  AFTER INSERT ON public."RegisteredOperationalPayment"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.jg_registered_operational_payment_conservation();
CREATE CONSTRAINT TRIGGER "FundAccountBalanceRegistration_operational_payment"
  AFTER INSERT ON public."FundAccountBalanceRegistration"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.kind = 'operational_payment')
  EXECUTE FUNCTION public.jg_registered_operational_payment_conservation();
`;
}

function enforcementSql() {
  return [
    enforcementSection(batchMigrationFile, "#403 实际采购批次容量触发器"),
    enforcementSection(migrationFile, "#404 报销明细数量约束"),
    operationalConservationSql()
  ].join("\n");
}

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("禁止生产执行");
  if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix://")) throw new Error("只允许本机 Docker");
  endpoint = process.env.DOCKER_HOST || command("docker", ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"],
    process.env, { quiet: true }).stdout.replace(/^"|"$/gu, "");
  if (!endpoint.startsWith("unix://")) throw new Error("只允许本机 Docker");
  const candidateSha = command("git", ["rev-parse", "HEAD"], process.env, { quiet: true }).stdout;
  const dirty = command("git", ["status", "--porcelain=v1"], process.env, { quiet: true }).stdout;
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
    containerId = docker(["run", "--detach", "--rm", "--pull=never", "--name", containerName,
      "--env", "POSTGRES_USER=jiangkong", "--env", `POSTGRES_PASSWORD=${password}`,
      "--env", `POSTGRES_DB=${database}`, "--publish", "127.0.0.1::5432", image], { quiet: true }).stdout;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("一次性容器标识无效");
    let port;
    for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
      port = /^127\.0\.0\.1:(\d+)$/u.exec(docker(["port", containerId, "5432/tcp"], { quiet: true }).stdout)?.[1];
      if (!port) await new Promise(resolve => setTimeout(resolve, 250));
    }
    if (!port) throw new Error("数据库必须仅监听本机回环地址");
    await phase("postgres-ready", () => docker(["exec", containerId, "sh", "-c",
      `for attempt in $(seq 1 150); do pg_isready -h 127.0.0.1 -U jiangkong -d ${database} && exit 0; sleep 0.2; done; exit 1`],
      { quiet: true }));
    const databaseUrl = `postgresql://jiangkong:${password}@127.0.0.1:${port}/${database}`;
    const env = { ...process.env, NODE_ENV: "test", DATABASE_URL: databaseUrl,
      APPROVAL_SMS_ENABLED: "false", SMS_ENABLED: "false", ISSUE404_DATABASE_URL: databaseUrl,
      ISSUE404_REIMBURSEMENT_RUN: "1" };
    await phase("prisma-generate", () => command("pnpm", ["--filter", "@jiangkong/api", "exec", "prisma", "generate"],
      env, { quiet: true }));
    await phase("schema-db-push", () => command("pnpm", ["--filter", "@jiangkong/api", "exec", "prisma", "db", "push", "--skip-generate"],
      { ...env, CHECKPOINT_DISABLE: "1" }, { quiet: true }));
    await phase("migration-enforcement", () => docker(["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1",
      "-U", "jiangkong", "-d", database], { quiet: true, input: enforcementSql() }));
    const tables = docker(["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c",
      `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';`], { quiet: true }).stdout;
    const triggers = docker(["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c",
      `SELECT count(*) FROM pg_trigger WHERE NOT tgisinternal AND tgname IN (
        'ActualPurchaseBatch_guard',
        'ActualPurchaseBatchCorrection_guard',
        'SpotProcurementPaymentExecution_actual_batch_capacity',
        'ExpenseClaimPaymentExecution_actual_batch_capacity',
        'PaymentExecutionRefund_guard');`], { quiet: true }).stdout;
    const quantityConstraints = docker(["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c",
      `SELECT count(*) FROM pg_constraint WHERE conname = 'ExpenseClaimLine_quantity_positive_check';`], { quiet: true }).stdout;
    await phase("pg-actual-purchase-spec", () => command("pnpm", ["--filter", "@jiangkong/api", "exec", "jest", "--runInBand",
      "--runTestsByPath", specFile], env, { timeout: 600_000 }));
    const receipt = {
      schemaVersion: 1, purpose: "ISSUE404_MULTI_CATEGORY_REIMBURSEMENT", status: "PASSED",
      candidateSha, worktreeClean: dirty.length === 0, containerImage: image, imageId, database,
      schemaMode: "PRISMA_DB_PUSH_FROM_SCHEMA_PRISMA_PLUS_MIGRATION_ENFORCEMENT",
      migrationLedgerReplayed: false, enforcementSource: "20261123220000_actual_purchase_batch#ENFORCEMENT-BEGIN + 20261124010000_expense_claim_line_quantity#ENFORCEMENT-BEGIN",
      publicTables: Number(tables), enforcementTriggers: Number(triggers),
      quantityCheckConstraints: Number(quantityConstraints),
      containerRuntime: "docker_postgresql16_disposable",
      phases, startedAt: startedAt.toISOString(), finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      scopeWarning: "本用例证明真实 PG 的多类别报销/垫付报销/批次占用/防重复计成本/退款容量行为；Schema 由 db push 建立后重放本票迁移 ENFORCEMENT 段的数量 CHECK，经营账成本分录以真实来源适配器输出验证（未重放经营账数据库函数），不是迁移重放"
    };
    process.stdout.write(`ISSUE404_RECEIPT ${JSON.stringify(receipt)}\n`);
  } finally {
    if (process.env.ISSUE404_KEEP === "1") {
      process.stderr.write(`ISSUE404_KEEP container=${containerName}\n`);
    } else {
      if (containerId && /^[a-f0-9]{64}$/u.test(containerId)) {
        try { docker(["rm", "--force", "--volumes", containerId], { quiet: true }); } catch {}
      }
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write(`ISSUE404_REIMBURSEMENT 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
