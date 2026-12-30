#!/usr/bin/env node
"use strict";

// #423 real PostgreSQL 16 verification for the position → fixed-entry matrix,
// dual-position union and work-item action groups.
//
// It creates only its own disposable container on 127.0.0.1, builds the API,
// creates the schema from prisma/schema.prisma with `prisma db push` (no
// migration replay), runs the guarded PG/HTTP checks and removes the container.
const { randomUUID, randomBytes } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { mkdtempSync, readFileSync, rmSync } = require("node:fs");
const { tmpdir } = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const image = "postgres:16";
const database = "jiangkong_issue423_navigation";
const checkFile = "prisma/issue423-navigation-http.test.cjs";
const refundEffectiveSqlFile =
  "services/api/prisma/migrations/20261129022000_payment_refund_effective_execution/migration.sql";
const signedSettlementLedgerSqlFile =
  "services/api/prisma/migrations/20261224020000_wave2_invoice_receipt_and_signed_settlement_retention/migration.sql";
const runId = randomUUID();
const containerName = `jiangkong-issue423-navigation-${runId}`;
const password = randomUUID();
const signedSettlementWitnessKey = randomBytes(32).toString("hex");
const temporaryRoot = mkdtempSync(path.join(tmpdir(), "issue423-navigation-"));
const storageRoot = path.join(temporaryRoot, "private-storage");
let containerId;
let endpoint;

function command(bin, args, env = process.env, { quiet = false, timeout = 300_000, input } = {}) {
  const result = spawnSync(bin, args, {
    cwd: root,
    env,
    encoding: "utf8",
    timeout,
    maxBuffer: 32 * 1024 * 1024,
    ...(input === undefined ? {} : { input })
  });
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`.replaceAll(password, "[redacted]");
  if (!quiet || result.status !== 0) process.stdout.write(output);
  if (result.error || result.status !== 0) {
    throw new Error(`ISSUE423_NAVIGATION 命令失败：${bin} ${args[0]}`);
  }
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}
const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);
const pnpm = () => process.env.PNPM_BIN?.trim() || "pnpm";

async function main() {
  if (process.env.NODE_ENV === "production") throw new Error("禁止生产执行");
  if (process.env.DOCKER_HOST && !process.env.DOCKER_HOST.startsWith("unix://")) {
    throw new Error("只允许本机 Docker");
  }
  endpoint = process.env.DOCKER_HOST || command(
    "docker",
    ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"],
    process.env,
    { quiet: true }
  ).stdout.replace(/^"|"$/gu, "");
  if (!endpoint.startsWith("unix://")) throw new Error("只允许本机 Docker");
  const candidateSha = command("git", ["rev-parse", "HEAD"], process.env, { quiet: true }).stdout;
  const dirty = command("git", ["status", "--porcelain=v1"], process.env, { quiet: true }).stdout;
  const imageId = docker(["images", "-q", image], { quiet: true }).stdout.split("\n")[0]?.trim() ?? "";
  if (!imageId) throw new Error(`本机缺少已缓存镜像 ${image}`);
  const runningBefore = docker(["ps", "-q"], { quiet: true }).stdout;
  const startedAt = new Date();
  const phases = [];
  const phase = async (name, run) => {
    const at = Date.now();
    const value = await run();
    phases.push({ name, durationMs: Date.now() - at });
    return value;
  };
  try {
    containerId = docker([
      "run", "--detach", "--rm", "--pull=never", "--name", containerName,
      "--env", "POSTGRES_USER=jiangkong", "--env", `POSTGRES_PASSWORD=${password}`,
      "--env", `POSTGRES_DB=${database}`, "--publish", "127.0.0.1::5432", imageId
    ], { quiet: true }).stdout;
    if (!/^[a-f0-9]{64}$/u.test(containerId)) throw new Error("一次性容器标识无效");
    let port;
    for (let attempt = 0; attempt < 40 && !port; attempt += 1) {
      port = /^127\.0\.0\.1:(\d+)$/u.exec(
        docker(["port", containerId, "5432/tcp"], { quiet: true }).stdout
      )?.[1];
      if (!port) await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!port) throw new Error("数据库必须仅监听本机回环地址");
    await phase("postgres-ready", () => docker([
      "exec", containerId, "sh", "-c",
      `for attempt in $(seq 1 150); do pg_isready -h 127.0.0.1 -U jiangkong -d ${database} && exit 0; sleep 0.2; done; exit 1`
    ], { quiet: true }));
    const databaseUrl = `postgresql://jiangkong:${password}@127.0.0.1:${port}/${database}`;
    const env = {
      ...process.env,
      NODE_ENV: "test",
      CI: "true",
      DATABASE_URL: databaseUrl,
      FILE_STORAGE_DRIVER: "local",
      FILE_STORAGE_ROOT: storageRoot,
      APPROVAL_SMS_ENABLED: "false",
      SMS_ENABLED: "false",
      JWT_ACCESS_SECRET: randomBytes(32).toString("hex"),
      JWT_REFRESH_SECRET: randomBytes(32).toString("hex"),
      SIGNED_SETTLEMENT_ATTACHMENT_WITNESS_KEY: signedSettlementWitnessKey
    };
    await phase("api-build", () => command(pnpm(), ["--filter", "@jiangkong/api", "build"], env, {
      quiet: true,
      timeout: 600_000
    }));
    await phase("schema-db-push", () => command(
      pnpm(),
      ["--filter", "@jiangkong/api", "exec", "prisma", "db", "push", "--skip-generate"],
      { ...env, CHECKPOINT_DISABLE: "1" },
      { quiet: true }
    ));
    // db push cannot create the payment-projection correction RPCs from migration
    // 20261129022000 or the signed-settlement relationship-ledger RPC from migration
    // 20261224020000; install both so /operating-funds-overview and
    // /contract-relationship-ledger match production read behavior.
    const signedSettlementMigrationSql = readFileSync(
      path.join(root, signedSettlementLedgerSqlFile),
      "utf8"
    );
    const signedLedgerFnMatch =
      /CREATE OR REPLACE FUNCTION public\.jg_read_signed_settlement_relationship_ledger_v1\([\s\S]*?\$ledger\$;/u.exec(
        signedSettlementMigrationSql
      );
    if (!signedLedgerFnMatch) {
      throw new Error("未找到 jg_read_signed_settlement_relationship_ledger_v1 生产迁移定义");
    }
    await phase("production-read-rpcs", () => docker(
      ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database],
      {
        quiet: true,
        input: [
          "CREATE EXTENSION IF NOT EXISTS pgcrypto;",
          readFileSync(path.join(root, refundEffectiveSqlFile), "utf8"),
          `CREATE TABLE IF NOT EXISTS public.jg_signed_settlement_attachment_witness_key (
            singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
            "key" bytea NOT NULL CHECK (pg_catalog.octet_length("key") = 32)
          );`,
          `INSERT INTO public.jg_signed_settlement_attachment_witness_key (singleton, "key")
            VALUES (true, decode('${signedSettlementWitnessKey}', 'hex'))
            ON CONFLICT (singleton) DO UPDATE SET "key" = EXCLUDED."key";`,
          signedLedgerFnMatch[0]
        ].join("\n")
      }
    ));
    const tables = docker([
      "exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c",
      "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"
    ], { quiet: true }).stdout;
    await phase("navigation-http-checks", () => command(
      pnpm(),
      ["--filter", "@jiangkong/api", "exec", "node", "--test", checkFile],
      env,
      { timeout: 600_000 }
    ));
    const runningAfter = docker(["ps", "-q"], { quiet: true }).stdout;
    const receipt = {
      schemaVersion: 1,
      purpose: "ISSUE423_NAVIGATION_MATRIX_AND_WORK_ITEM_GROUPS",
      status: "PASSED",
      candidateSha,
      worktreeClean: dirty.length === 0,
      containerImage: image,
      imageId,
      database,
      schemaMode: "PRISMA_DB_PUSH_FROM_SCHEMA_PRISMA",
      migrationLedgerReplayed: false,
      publicTables: Number(tables),
      containerRuntime: "docker_postgresql16_disposable",
      smsProvider: "DISABLED",
      dockerContainersRunningBefore: runningBefore ? runningBefore.split("\n").length : 0,
      dockerContainersRunningAfter: runningAfter ? runningAfter.split("\n").length : 0,
      phases,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime(),
      scopeWarning:
        "本用例证明真实 PG/HTTP 的岗位入口矩阵、兼岗并集与待办分组计数；Schema 由 db push 建立，不是迁移重放；不含短信送达与浏览器渲染"
    };
    process.stdout.write(`ISSUE423_RECEIPT ${JSON.stringify(receipt)}\n`);
  } finally {
    if (process.env.ISSUE423_KEEP === "1") {
      process.stderr.write(`ISSUE423_KEEP container=${containerName}\n`);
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
    process.stderr.write(
      `ISSUE423_NAVIGATION 失败：${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  });
}
