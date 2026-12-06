#!/usr/bin/env node
"use strict";

// Disposable local PostgreSQL 16 verification for the simple historical contract
// takeover E2E suite (src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts).
// Starts an isolated 127.0.0.1 postgres:16 container (--pull=never), applies the
// pre-ACL migration history (through 20261108160000_operating_amount_protocol_v2),
// synchronizes remaining tables via `prisma db push`, applies the non-destructive
// 20261206200000_contract_invoice_type_none migration, seeds a disposable
// OperatingLedgerWriteSecret, runs the PG16 E2E suite, and removes the container.
const { randomUUID, randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const migrationsDir = path.join(__dirname, "migrations");
const operatingWriteGuardMigration = path.join(
  migrationsDir,
  "20260814120000_operating_ledger_runtime_write_guard",
  "migration.sql"
);
const operatingV7PayloadMigration = path.join(
  migrationsDir,
  "20260831120000_pol13d_fund_execution_v7",
  "migration.sql"
);
const operatingProtocolV2Migration = path.join(
  migrationsDir,
  "20261108160000_operating_amount_protocol_v2",
  "migration.sql"
);
const contractChangeDetailReadsMigration = path.join(
  migrationsDir,
  "20261119004300_contract_change_detail_reads",
  "migration.sql"
);
const contractSignedChangeListMigration = path.join(
  migrationsDir,
  "20261119004600_contract_signed_change_list",
  "migration.sql"
);
const ordinaryContractTaxEntryMigration = path.join(
  migrationsDir,
  "20261119005000_ordinary_contract_tax_entry",
  "migration.sql"
);
const textPaymentAgreementMigration = path.join(
  migrationsDir,
  "20261128000000_text_agreement_direct_payment",
  "migration.sql"
);
const invoiceNoneMigration = path.join(
  migrationsDir,
  "20261206200000_contract_invoice_type_none",
  "migration.sql"
);
const database = "jiangkong_contract_simple_takeover";
const specFile = "src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts";
const runId = randomUUID();
const containerName = `jiangkong-simple-takeover-${runId}`;
const password = randomUUID();
const operatingLedgerSecret = randomBytes(24).toString("hex");
const temporaryRoot = mkdtempSync(path.join(tmpdir(), "simple-takeover-pg16-"));
const storageRoot = path.join(temporaryRoot, "private-storage");
let containerId;
let endpoint;
let image;

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input } = {}) {
  const result = spawnSync(bin, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input })
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`
    .replaceAll(password, "[redacted]")
    .replaceAll(operatingLedgerSecret, "[redacted]");
  if (!quiet || result.status !== 0) process.stdout.write(output);
  if (result.error || result.status !== 0) {
    throw new Error(`SIMPLE_TAKEOVER_PG16 命令失败：${bin} ${args[0]}`);
  }
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);
const pnpm = () => process.env.PNPM_BIN?.trim() || "pnpm";

function resolvePostgresImage() {
  const requested = process.env.SIMPLE_TAKEOVER_PG_IMAGE?.trim() || "postgres:16";
  try {
    const id = docker(["image", "inspect", "--format", "{{.Id}}", requested], { quiet: true }).stdout;
    if (/^sha256:[a-f0-9]{64}$/u.test(id)) return { id, ref: requested };
  } catch {}
  const listing = docker(["images", "--format", "{{.ID}} {{.Repository}}:{{.Tag}}"], { quiet: true }).stdout;
  const cached = listing
    .split("\n")
    .map((line) => line.trim().split(/\s+/u))
    .find(([, ref]) => ref === "postgres:16");
  if (!cached) throw new Error("本机缺少已缓存镜像 postgres:16，请先准备隔离 PostgreSQL 16 镜像");
  const fullId = docker(["image", "inspect", "--format", "{{.Id}}", `sha256:${cached[0]}`], { quiet: true }).stdout;
  if (!/^sha256:[a-f0-9]{64}$/u.test(fullId)) {
    throw new Error("无法固定隔离 PostgreSQL 16 镜像的完整标识");
  }
  return { id: fullId, ref: cached[1] };
}

function sliceMigrationSql(filePath, startMarker, endMarker) {
  const fullSql = readFileSync(filePath, "utf8");
  const start = fullSql.indexOf(startMarker);
  const end = fullSql.indexOf(endMarker, start);
  if (start === -1 || end === -1) {
    throw new Error(`未找到 SQL 边界：${path.basename(path.dirname(filePath))}`);
  }
  return `BEGIN;\n${fullSql.slice(start, end)}\nCOMMIT;\n`;
}

function requiredPgFunctionsSql() {
  return [
    readFileSync(operatingWriteGuardMigration, "utf8"),
    sliceMigrationSql(
      operatingV7PayloadMigration,
      'ALTER TYPE "OperatingLedgerFactWritePayload"',
      'CREATE TABLE "ExecutionAllocationConsequence" ('
    ),
    sliceMigrationSql(
      operatingProtocolV2Migration,
      'CREATE TYPE public."OperatingLedgerFactWritePayloadV2" AS (',
      "CREATE FUNCTION public.jg_contract_economic_review_ownership_date"
    ),
    readFileSync(contractChangeDetailReadsMigration, "utf8"),
    readFileSync(contractSignedChangeListMigration, "utf8"),
    sliceMigrationSql(
      ordinaryContractTaxEntryMigration,
      "CREATE FUNCTION public.jg_read_ordinary_contract_tax_fact_v1",
      "CREATE FUNCTION public.jg_write_ordinary_contract_tax_fact_v1"
    ),
    sliceMigrationSql(
      textPaymentAgreementMigration,
      "CREATE FUNCTION public.jg_read_text_payment_agreement_v1(",
      "CREATE OR REPLACE FUNCTION public.jg_freeze_signed_payment_agreement_v1()"
    ),
    readFileSync(invoiceNoneMigration, "utf8"),
    `INSERT INTO public."OperatingLedgerWriteSecret" ("id", "secretHash") VALUES (1, public.crypt('${operatingLedgerSecret}', public.gen_salt('bf'))) ON CONFLICT ("id") DO UPDATE SET "secretHash" = EXCLUDED."secretHash";`
  ];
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
  const dirty = command("git", ["status", "--porcelain=v1"], process.env, { quiet: true }).stdout;
  image = resolvePostgresImage();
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
        "--env",
        "POSTGRES_USER=jiangkong",
        "--env",
        `POSTGRES_PASSWORD=${password}`,
        "--env",
        `POSTGRES_DB=${database}`,
        "--publish",
        "127.0.0.1::5432",
        image.id
      ],
      { quiet: true }
    ).stdout;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("一次性容器标识无效");

    let port;
    for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
      port = /^127\.0\.0\.1:(\d+)$/u.exec(
        docker(["port", containerId, "5432/tcp"], { quiet: true }).stdout
      )?.[1];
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

    const serverVersion = docker(
      ["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c", "SHOW server_version_num;"],
      { quiet: true }
    ).stdout;

    const databaseUrl = `postgresql://jiangkong:${password}@127.0.0.1:${port}/${database}?schema=public`;
    const env = {
      ...process.env,
      NODE_ENV: "test",
      CI: "true",
      DATABASE_URL: databaseUrl,
      OPERATING_LEDGER_DB_WRITE_SECRET: operatingLedgerSecret,
      FILE_STORAGE_DRIVER: "local",
      FILE_STORAGE_ROOT: storageRoot,
      APPROVAL_SMS_ENABLED: "false",
      SMS_ENABLED: "false",
      JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(32).toString("hex")
    };

    await phase("prisma-generate", () =>
      command(pnpm(), ["--filter", "@jiangkong/api", "exec", "prisma", "generate"], env, { quiet: true })
    );

    await phase("schema-db-push", () =>
      command(
        pnpm(),
        ["--filter", "@jiangkong/api", "exec", "prisma", "db", "push", "--skip-generate"],
        { ...env, CHECKPOINT_DISABLE: "1" },
        { quiet: true }
      )
    );

    await phase("operating-guard-and-invoice-none-sql", () => {
      for (const sql of requiredPgFunctionsSql()) {
        docker(
          ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database],
          { quiet: true, input: sql }
        );
      }
    });

    const tables = docker(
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
        `SELECT count(*) FROM information_schema.tables WHERE table_schema='public';`
      ],
      { quiet: true }
    ).stdout;

    await phase("pg-simple-takeover-spec", () =>
      command(
        pnpm(),
        ["--filter", "@jiangkong/api", "exec", "jest", "--runInBand", "--runTestsByPath", specFile],
        { ...env, RUN_SIMPLE_TAKEOVER_E2E_PG16: "1" },
        { timeout: 600_000 }
      )
    );

    const receipt = {
      schemaVersion: 1,
      purpose: "CONTRACT_SIMPLE_TAKEOVER_E2E_PG16",
      status: "PASSED",
      candidateSha,
      worktreeClean: dirty.length === 0,
      containerImage: image.ref,
      imageId: image.id,
      database,
      serverVersionNum: Number(serverVersion),
      schemaMode: "PRISMA_DB_PUSH_WITH_OPERATING_GUARD_AND_INVOICE_NONE",
      publicTables: Number(tables),
      containerRuntime: "docker_postgresql16_disposable",
      smsProvider: "DISABLED",
      phases,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime()
    };
    process.stdout.write(`SIMPLE_TAKEOVER_RECEIPT ${JSON.stringify(receipt)}\n`);
  } finally {
    if (process.env.SIMPLE_TAKEOVER_KEEP === "1") {
      process.stderr.write(`SIMPLE_TAKEOVER_KEEP container=${containerName}\n`);
    } else {
      if (containerId && /^[a-f0-9]{64}$/u.test(containerId)) {
        try {
          docker(["rm", "--force", "--volumes", containerId], { quiet: true });
        } catch {}
      }
      rmSync(temporaryRoot, { recursive: true, force: true });
    }
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`SIMPLE_TAKEOVER_PG16 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
