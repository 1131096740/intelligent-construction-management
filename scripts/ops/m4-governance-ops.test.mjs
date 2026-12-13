import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  assertReadOnlySqlOnly,
  CONSISTENCY_SQL_CHECKS,
  evaluateConsistencySnapshot,
  formatBossWeeklyDigest,
  queryReadOnlySnapshotViaPrisma,
  resolvePrismaClientModule,
  runWatchdogCli,
  SECURITY_SUMMARY_SQL
} from "./weekly-consistency-and-boss-digest.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const DRILL_SCRIPT = join(REPO_ROOT, "deploy/ops/monthly-cos-restore-drill.sh");
const WATCHDOG_SCRIPT = join(REPO_ROOT, "scripts/ops/weekly-consistency-and-boss-digest.mjs");

test("monthly-cos-restore-drill.sh passes bash syntax check, isolates container, and uses exact COS flags", () => {
  execFileSync("bash", ["-n", DRILL_SCRIPT], { encoding: "utf8" });
  const source = readFileSync(DRILL_SCRIPT, "utf8");
  assert.match(source, /trap cleanup EXIT INT TERM/);
  assert.match(source, /docker rm --force --volumes/);
  assert.match(source, /--dry-run/);
  assert.match(source, /--network none/);
  assert.doesNotMatch(source, /-p "127\.0\.0\.1::5432"/);
  assert.match(source, /POSTGRES_PASSWORD="\$EPHEMERAL_PASS" docker run -d/);
  assert.match(source, /-e POSTGRES_PASSWORD\b/);
  assert.doesNotMatch(source, /-e "POSTGRES_PASSWORD=/);
  assert.match(source, /--file "\$ACTIVE_DUMP"/);
  assert.match(source, /--sha256 "\$RESOLVED_EXPECTED_SHA256"/);
  assert.doesNotMatch(source, /--output-file/);
  assert.doesNotMatch(source, /bash -c/);
});

test("monthly-cos-restore-drill.sh validates NOTIFY_CMD as regular executable non-symlink file without bash -c", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-m4-drill-notify-"));
  try {
    const notifyScript = join(dir, "notify.sh");
    const notifyLog = join(dir, "notify.log");
    writeFileSync(
      notifyScript,
      `#!/usr/bin/env bash
printf '%s|%s|%s\\n' "$JG_DRILL_STATUS" "$JG_DRILL_BACKUP_KEY" "$JG_DRILL_SUMMARY" > ${JSON.stringify(notifyLog)}
`
    );
    chmodSync(notifyScript, 0o755);

    const dumpFile = join(dir, "sample.dump");
    const content = Buffer.from("synthetic-dump");
    writeFileSync(dumpFile, content);
    writeFileSync(`${dumpFile}.sha256`, `${createHash("sha256").update(content).digest("hex")}  sample.dump\n`);

    const okOut = execFileSync(
      "bash",
      [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--notify-cmd", notifyScript],
      { encoding: "utf8" }
    );
    assert.match(okOut, /\[DRY-RUN\]/);
    assert.match(readFileSync(notifyLog, "utf8"), /^dry_run\|sample\.dump\|/u);

    // Rejects command injection with whitespace
    assert.throws(() => {
      execFileSync(
        "bash",
        [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--notify-cmd", `${notifyScript} --extra`],
        { encoding: "utf8", stdio: "pipe" }
      );
    });

    // Rejects symlink NOTIFY_CMD
    const symlinkNotify = join(dir, "notify-link.sh");
    symlinkSync(notifyScript, symlinkNotify);
    assert.throws(() => {
      execFileSync(
        "bash",
        [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--notify-cmd", symlinkNotify],
        { encoding: "utf8", stdio: "pipe" }
      );
    });

    // Rejects non-executable file
    const nonExec = join(dir, "non-exec.sh");
    writeFileSync(nonExec, "#!/usr/bin/env bash\nexit 0\n");
    chmodSync(nonExec, 0o644);
    assert.throws(() => {
      execFileSync(
        "bash",
        [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--notify-cmd", nonExec],
        { encoding: "utf8", stdio: "pipe" }
      );
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("monthly-cos-restore-drill.sh validates local dump SHA-256 and writes atomic JSON receipt in --dry-run", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-m4-drill-test-"));
  try {
    const dumpFile = join(dir, "sample-20261210.dump");
    const checksumFile = `${dumpFile}.sha256`;
    const receiptFile = join(dir, "receipts", "monthly-drill.json");
    const content = Buffer.from("synthetic-pg-dump-payload-for-dry-run");
    writeFileSync(dumpFile, content);
    const digest = createHash("sha256").update(content).digest("hex");
    writeFileSync(checksumFile, `${digest}  sample-20261210.dump\n`);

    const stdout = execFileSync(
      "bash",
      [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--receipt-file", receiptFile],
      { encoding: "utf8" }
    );
    assert.match(stdout, /\[DRY-RUN\]/);

    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(receipt.status, "dry_run");
    assert.equal(receipt.backupKey, "sample-20261210.dump");
    assert.equal(receipt.sha256Verified, true);
    assert.match(receipt.summary, /SHA-256/);

    // Explicit --expected-sha256 and --sha256-file work cleanly in --dry-run
    const explicitOut = execFileSync(
      "bash",
      [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--expected-sha256", digest, "--receipt-file", receiptFile],
      { encoding: "utf8" }
    );
    assert.match(explicitOut, /\[DRY-RUN\]/);

    // Tampered checksum must fail closed and record failed receipt
    writeFileSync(checksumFile, `${"0".repeat(64)}  sample-20261210.dump\n`);
    assert.throws(() => {
      execFileSync(
        "bash",
        [DRILL_SCRIPT, "--dry-run", "--local-dump", dumpFile, "--receipt-file", receiptFile],
        { encoding: "utf8", stdio: "pipe" }
      );
    });
    const failedReceipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(failedReceipt.status, "failed");
    assert.equal(failedReceipt.sha256Verified, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("weekly-consistency-and-boss-digest.mjs enforces read-only SQL, valid schema columns, and Prisma read-only execution", async () => {
  assert.equal(CONSISTENCY_SQL_CHECKS.length, 5);
  for (const check of CONSISTENCY_SQL_CHECKS) {
    assert.doesNotThrow(() => assertReadOnlySqlOnly(check.sql));
  }
  const fileCheck = CONSISTENCY_SQL_CHECKS.find((c) => c.key === "orphaned_active_files");
  assert.ok(fileCheck);
  assert.match(fileCheck.sql, /"objectKey"/);
  assert.match(fileCheck.sql, /"storageStatus" = 'active'/);
  assert.doesNotMatch(fileCheck.sql, /"storageKey"/);

  const outboxCheck = CONSISTENCY_SQL_CHECKS.find((c) => c.key === "outbox_dead_letters");
  assert.ok(outboxCheck);
  assert.match(outboxCheck.sql, /"status" = 'dead'/);
  assert.doesNotMatch(outboxCheck.sql, /"status" = 'failed'/);
  assert.match(outboxCheck.sql, /"status" = 'pending' AND "nextAttemptAt" < NOW\(\) - INTERVAL '1 hour'/);
  assert.doesNotMatch(outboxCheck.sql, /"createdAt" < NOW\(\)/);

  const scriptSource = readFileSync(WATCHDOG_SCRIPT, "utf8");
  assert.doesNotMatch(scriptSource, /execFileSync\("psql"/);
  assert.doesNotMatch(scriptSource, /node:child_process/);

  assert.doesNotThrow(() => assertReadOnlySqlOnly(SECURITY_SUMMARY_SQL));
  assert.throws(() => assertReadOnlySqlOnly("DELETE FROM \"AuditLog\";"));
  assert.throws(() => assertReadOnlySqlOnly("SELECT * FROM \"User\"; DROP TABLE \"User\";"));

  // Verify real @prisma/client resolves cleanly from services/api
  const prismaMod = resolvePrismaClientModule();
  assert.equal(typeof prismaMod.PrismaClient, "function");

  // Verify --execute queries via PrismaClient inside SET TRANSACTION READ ONLY and always disconnects
  const executedRaw = [];
  const queriedRaw = [];
  let connected = false;
  let disconnected = false;
  let receivedUrl = "";
  class FakePrismaClient {
    constructor(opts) {
      receivedUrl = opts?.datasources?.db?.url ?? "";
    }
    async $connect() {
      connected = true;
    }
    async $disconnect() {
      disconnected = true;
    }
    async $transaction(fn) {
      return fn({
        $executeRawUnsafe: async (sql) => {
          executedRaw.push(sql);
          return 0;
        },
        $queryRawUnsafe: async (sql) => {
          queriedRaw.push(sql);
          if (sql.includes("FROM \"AuditLog\"")) {
            return [{ loginCount: 15, failedLoginCount: 1, twoFactorVerifiedCount: 2, sessionRevokeCount: 0, massDownloadAlertCount: 0, exportAndDownloadCount: 4, privilegeAndPasswordChanges: 0 }];
          }
          return [];
        }
      });
    }
  }

  const fakeUrl = "postgresql://readonly@127.0.0.1:5432/jiangkong_test";
  const snapshot = await queryReadOnlySnapshotViaPrisma(fakeUrl, { PrismaClientClass: FakePrismaClient });
  assert.equal(receivedUrl, fakeUrl);
  assert.equal(connected, true);
  assert.equal(disconnected, true);
  assert.deepEqual(executedRaw, ["SET TRANSACTION READ ONLY"]);
  assert.equal(queriedRaw.length, CONSISTENCY_SQL_CHECKS.length + 1);
  assert.equal(snapshot.security.loginCount, 15);
});

test("evaluateConsistencySnapshot & formatBossWeeklyDigest render green and red plain-Chinese digests", () => {
  const cleanReport = evaluateConsistencySnapshot({
    generatedAt: "2026-12-10T01:00:00.000Z",
    consistency: {},
    security: {
      windowDays: 7,
      loginCount: 84,
      failedLoginCount: 2,
      twoFactorVerifiedCount: 4,
      sessionRevokeCount: 1,
      massDownloadAlertCount: 0,
      exportAndDownloadCount: 19,
      privilegeAndPasswordChanges: 1
    }
  });
  assert.equal(cleanReport.overallStatus, "healthy");
  assert.equal(cleanReport.totalViolationCount, 0);

  const cleanDigest = formatBossWeeklyDigest(cleanReport);
  assert.match(cleanDigest.subject, /全项平安/);
  assert.match(cleanDigest.textBody, /绿灯通过/);
  assert.match(cleanDigest.textBody, /正常登录：84 次/);

  const alertReport = evaluateConsistencySnapshot({
    generatedAt: "2026-12-10T01:00:00.000Z",
    consistency: {
      overpaid_settlements: [{ ref: "JS-2026-009" }],
      outbox_dead_letters: [{ ref: "outbox-1" }, { ref: "outbox-2" }]
    },
    security: {
      windowDays: 7,
      loginCount: 40,
      failedLoginCount: 18,
      twoFactorVerifiedCount: 2,
      sessionRevokeCount: 3,
      massDownloadAlertCount: 1,
      exportAndDownloadCount: 62,
      privilegeAndPasswordChanges: 2
    }
  });
  assert.equal(alertReport.overallStatus, "critical");
  assert.equal(alertReport.totalViolationCount, 3);

  const alertDigest = formatBossWeeklyDigest(alertReport);
  assert.match(alertDigest.subject, /需立即核查/);
  assert.match(alertDigest.textBody, /红灯告警/);
  assert.match(alertDigest.textBody, /JS-2026-009/);
  assert.match(alertDigest.textBody, /高频批量下载告警：1 次/);
});

test("weekly-consistency-and-boss-digest.mjs CLI supports --dry-run, --fixture-file, --receipt-file, and --json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-m4-watchdog-test-"));
  try {
    const fixtureFile = join(dir, "snapshot.json");
    const receiptFile = join(dir, "weekly-receipt.json");
    writeFileSync(
      fixtureFile,
      JSON.stringify({
        generatedAt: "2026-12-10T01:00:00.000Z",
        consistency: {
          orphaned_active_files: [{ ref: "file-orphan-01" }]
        },
        security: {
          windowDays: 7,
          loginCount: 12,
          failedLoginCount: 0,
          twoFactorVerifiedCount: 1,
          sessionRevokeCount: 0,
          massDownloadAlertCount: 0,
          exportAndDownloadCount: 5,
          privilegeAndPasswordChanges: 0
        }
      })
    );

    const result = await runWatchdogCli([
      "--dry-run",
      "--fixture-file",
      fixtureFile,
      "--receipt-file",
      receiptFile,
      "--json"
    ]);
    assert.equal(result.exitCode, 0);
    assert.equal(result.report.overallStatus, "warning");
    const parsedOut = JSON.parse(result.stdout);
    assert.equal(parsedOut.overallStatus, "warning");
    assert.equal(parsedOut.totalViolationCount, 1);

    const savedReceipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(savedReceipt.mode, "dry_run");
    assert.equal(savedReceipt.overallStatus, "warning");

    // Verify direct Node CLI invocation defaults to --dry-run safely
    const cliStdout = execFileSync(process.execPath, [WATCHDOG_SCRIPT, "--dry-run"], {
      encoding: "utf8"
    });
    assert.match(cliStdout, /建工智管每周对账与安全简报/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("weekly-consistency-and-boss-digest.mjs rejects --webhook-url CLI flag, enforces https:, and supports env / --webhook-url-file", async () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-m4-webhook-test-"));
  try {
    const fixtureFile = join(dir, "snapshot.json");
    writeFileSync(
      fixtureFile,
      JSON.stringify({
        generatedAt: "2026-12-10T01:00:00.000Z",
        consistency: {},
        security: { windowDays: 7, loginCount: 5 }
      })
    );

    await assert.rejects(
      runWatchdogCli(["--dry-run", "--webhook-url", "https://example.invalid/hook"]),
      /禁止|禁用|--webhook-url/u
    );
    await assert.rejects(
      runWatchdogCli(["--dry-run", "--webhook-url=https://example.invalid/hook"]),
      /禁止|禁用|--webhook-url/u
    );

    await assert.rejects(
      runWatchdogCli(["--dry-run", "--fixture-file", fixtureFile], {
        WEEKLY_DIGEST_WEBHOOK_URL: "http://example.invalid/insecure"
      }),
      /https:/u
    );

    const webhookFile = join(dir, "webhook.url");
    writeFileSync(webhookFile, "https://example.invalid/from-file\n", { mode: 0o600 });
    const symlinkWebhookFile = join(dir, "webhook-link.url");
    symlinkSync(webhookFile, symlinkWebhookFile);

    await assert.rejects(
      runWatchdogCli(["--dry-run", "--fixture-file", fixtureFile, "--webhook-url-file", symlinkWebhookFile]),
      /非软链/u
    );

    const sent = [];
    const fakeFetch = async (url, init) => {
      sent.push({ url, init });
      return { ok: true, status: 200 };
    };

    // Env var delivery in --execute mode
    const envRes = await runWatchdogCli(
      ["--execute", "--fixture-file", fixtureFile],
      { WEEKLY_DIGEST_WEBHOOK_URL: "https://example.invalid/from-env" },
      { fetch: fakeFetch }
    );
    assert.equal(envRes.exitCode, 0);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].url, "https://example.invalid/from-env");

    // --webhook-url-file delivery in --execute mode
    const fileRes = await runWatchdogCli(
      ["--execute", "--fixture-file", fixtureFile, "--webhook-url-file", webhookFile],
      {},
      { fetch: fakeFetch }
    );
    assert.equal(fileRes.exitCode, 0);
    assert.equal(sent.length, 2);
    assert.equal(sent[1].url, "https://example.invalid/from-file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
