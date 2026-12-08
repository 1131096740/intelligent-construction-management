#!/usr/bin/env node
"use strict";

// F11 real PostgreSQL 16 randomized interleaved financial state-machine gate (#557).
// Creates an isolated disposable postgres:16 container on 127.0.0.1, replays the full
// production Prisma migration chain, executes fast-check randomized payment/withdrawal/
// correction/refund/replay sequences, and guarantees container + anonymous-volume cleanup
// on normal exit, failure, or SIGINT/SIGTERM before emitting a receipt.
const { randomBytes, randomUUID } = require("node:crypto");
const { spawnSync } = require("node:child_process");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const database = "jiangkong_f11_state_machine";
const specFile = "src/database/f11-financial-state-machine.pg.spec.ts";
const constraintsSqlFile = "services/api/prisma/issue400-payment-refund-constraints.sql";
const refundEffectiveSqlFile =
  "services/api/prisma/migrations/20261129022000_payment_refund_effective_execution/migration.sql";
const runId = randomUUID();
const containerName = `jiangkong-f11-state-machine-${runId}`;
const password = randomUUID();

let containerId;
let endpoint;
let image;
let cleanedUp = false;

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
    throw new Error(`F11 命令失败：${bin} ${args[0]}`);
  }
  return { stdout: (result.stdout ?? "").trim(), stderr: (result.stderr ?? "").trim() };
}

const docker = (args, options) => command("docker", ["--host", endpoint, ...args], process.env, options);
const pnpm = () => process.env.PNPM_BIN?.trim() || "pnpm";

function resolvePostgresImage() {
  const requested = process.env.F11_PG_IMAGE?.trim() || "postgres:16";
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

function cleanupContainer() {
  if (cleanedUp) return;
  cleanedUp = true;
  if (!endpoint || !containerId || !/^[a-f0-9]{64}$/u.test(containerId)) return;
  docker(["rm", "--force", "--volumes", containerId], { quiet: true });
}

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    try {
      cleanupContainer();
    } catch {}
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

  let receipt = null;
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

    const serverVersion = docker(
      ["exec", containerId, "psql", "-X", "-A", "-t", "-U", "jiangkong", "-d", database, "-c", "SHOW server_version_num;"],
      { quiet: true }
    ).stdout;
    const databaseUrl = `postgresql://jiangkong:${password}@127.0.0.1:${port}/${database}`;
    const env = {
      ...process.env,
      NODE_ENV: "test",
      CI: "true",
      DATABASE_URL: databaseUrl,
      F11_PG16_STATE_MACHINE_DATABASE_URL: databaseUrl,
      FILE_STORAGE_DRIVER: "local",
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
    await phase("pgcrypto-extension", () =>
      docker(
        ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database],
        { quiet: true, input: "CREATE EXTENSION IF NOT EXISTS pgcrypto;\n" }
      )
    );
    await phase("payment-refund-constraints", () =>
      docker(
        ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database],
        { quiet: true, input: readFileSync(path.join(root, constraintsSqlFile), "utf8") }
      )
    );
    await phase("payment-refund-effective-execution-sql", () =>
      docker(
        ["exec", "-i", containerId, "psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "jiangkong", "-d", database],
        { quiet: true, input: readFileSync(path.join(root, refundEffectiveSqlFile), "utf8") }
      )
    );

    const publicTables = docker(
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

    await phase("f11-pg16-state-machine-spec", () =>
      command(
        pnpm(),
        ["--filter", "@jiangkong/api", "exec", "jest", "--runInBand", "--runTestsByPath", specFile],
        { ...env, F11_PG16_STATE_MACHINE_RUN: "1" },
        { timeout: 600_000 }
      )
    );

    receipt = {
      schemaVersion: 1,
      purpose: "F11_PG16_RANDOMIZED_FINANCIAL_STATE_MACHINE",
      status: "PASSED",
      runId,
      candidateSha,
      worktreeClean: dirty.length === 0,
      containerImage: image.ref,
      imageId: image.id,
      database,
      serverVersionNum: Number(serverVersion),
      schemaMode: "PRISMA_DB_PUSH_PLUS_PROD_PAYMENT_TRIGGERS_AND_FUNCTIONS",
      publicTables: Number(publicTables),
      sqlGuardsApplied: [constraintsSqlFile, refundEffectiveSqlFile],
      containerRuntime: "docker_postgresql16_disposable",
      smsProvider: "DISABLED",
      phases,
      startedAt: startedAt.toISOString(),
      finishedAt: new Date().toISOString(),
      durationMs: Date.now() - startedAt.getTime()
    };
  } finally {
    cleanupContainer();
  }

  // Verify the disposable container is completely removed before emitting PASSED receipt.
  const remaining = docker(["ps", "-a", "--filter", `name=^/${containerName}$`, "--format", "{{.ID}}"], {
    quiet: true
  }).stdout;
  if (remaining) {
    throw new Error(`F11 一次性容器清理后仍存在：${remaining}`);
  }
  if (receipt) {
    process.stdout.write(`F11_STATE_MACHINE_RECEIPT ${JSON.stringify({ ...receipt, cleanupOutcome: "removed_verified" })}\n`);
  }
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`F11 失败：${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
