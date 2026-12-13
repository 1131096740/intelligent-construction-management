import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, "../..");
const WATCHDOG_SCRIPT = join(SCRIPT_DIR, "daily-reconciliation-watchdog.sh");
const SERVICE_UNIT = join(SCRIPT_DIR, "systemd", "jiangkong-daily-reconciliation.service");
const TIMER_UNIT = join(SCRIPT_DIR, "systemd", "jiangkong-daily-reconciliation.timer");
const RECONCILIATION_ENV_EXAMPLE = join(REPO_ROOT, "deploy", "systemd", "reconciliation.env.example");
const DAILY_RECON_TS = join(
  REPO_ROOT,
  "services",
  "api",
  "src",
  "scripts",
  "daily-operating-reconciliation.ts"
);

function createFakeCurlBin(binDir, logFile, { failHealthUrl = "" } = {}) {
  const curlPath = join(binDir, "curl");
  const script = `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const logFile = ${JSON.stringify(logFile)};
const failHealthUrl = ${JSON.stringify(failHealthUrl)};

let configPath = "";
let configBody = "";
let dataPayload = "";
let stdinBody = "";
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--config") configPath = args[++i] || "";
  if (args[i] === "-d") dataPayload = args[++i] || "";
}
if (configPath && fs.existsSync(configPath)) {
  configBody = fs.readFileSync(configPath, "utf8");
}
if (args.includes("--upload-file")) {
  stdinBody = fs.readFileSync(0, "utf8");
}
const lastArg = args[args.length - 1] || "";
fs.appendFileSync(logFile, JSON.stringify({ args, configBody, dataPayload, stdinBody }) + "\\n");
if (failHealthUrl && lastArg === failHealthUrl) {
  process.exit(22);
}
process.exit(0);
`;
  writeFileSync(curlPath, script, { mode: 0o755 });
  chmodSync(curlPath, 0o755);
}

function makeReconciliationJson(overrides = {}) {
  return JSON.stringify({
    schemaVersion: 1,
    mode: "readonly",
    executedAt: "2026-12-11T07:30:00.000Z",
    durationMs: 120,
    projectCodeFilter: null,
    overallStatus: "healthy",
    summary: "每日只读对账通过：6/6 个启用经营账项目全部 0 差异（共核验 29 条经营事实），5 项全局资金红线 0 异常",
    totals: {
      projectsScanned: 6,
      projectsConsistent: 6,
      projectsWithDifferences: 0,
      projectsWithErrors: 0,
      totalFacts: 29,
      totalImpacts: 54,
      totalDifferenceCount: 0,
      criticalSqlViolations: 0,
      warningSqlViolations: 0
    },
    projects: [
      {
        projectId: "p1",
        projectCode: "JGXM-001",
        projectName: "一号项目",
        operatingLedgerEffectiveDate: "2026-10-16",
        status: "consistent",
        expectedFacts: 6,
        actualFacts: 6,
        expectedImpacts: 12,
        actualImpacts: 12,
        differenceCount: 0,
        differences: [],
        differencesTruncated: false,
        errorMessage: null,
        durationMs: 20
      }
    ],
    globalSqlChecks: [],
    ...overrides
  });
}

function readCurlLog(logFile) {
  try {
    return readFileSync(logFile, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

test("daily-reconciliation-watchdog.sh passes bash -n and systemd units enforce read-only hardening", () => {
  execFileSync("bash", ["-n", WATCHDOG_SCRIPT], { encoding: "utf8" });
  const sh = readFileSync(WATCHDOG_SCRIPT, "utf8");
  assert.match(sh, /trap cleanup_sensitive_temp_files EXIT/u);
  assert.match(sh, /chmod 600/u);
  assert.match(sh, /fs\.chmodSync\(tempPath,\s*0o644\)/u);
  assert.doesNotMatch(sh, /\bcurl\s+[^#\n]*SMTP_PASSWORD/u);
  assert.doesNotMatch(sh, /bash\s+-c/u);
  assert.doesNotMatch(sh, /RECONCILIATION_RUNNER_CMD/u);

  const service = readFileSync(SERVICE_UNIT, "utf8");
  assert.match(service, /^Type=oneshot$/mu);
  assert.match(service, /^User=jiangkong-reconcile$/mu);
  assert.match(service, /^Group=jiangkong-reconcile$/mu);
  assert.doesNotMatch(service, /^User=(?:root|jiangkong|ubuntu)$/mu);
  assert.doesNotMatch(service, /^Group=(?:root|jiangkong|ubuntu)$/mu);
  assert.match(service, /^UMask=0077$/mu);
  assert.match(service, /^WorkingDirectory=\/srv\/jiangkong\/apps\/api$/mu);
  assert.match(service, /^EnvironmentFile=\/etc\/jiangkong\/reconciliation\.env$/mu);
  assert.match(service, /^EnvironmentFile=-\/etc\/jiangkong\/reconciliation-alert\.env$/mu);
  assert.doesNotMatch(service, /\/etc\/jiangkong\/api\.env/u);
  assert.doesNotMatch(service, /\/etc\/jiangkong\/healthcheck\.env/u);
  assert.match(service, /^ReadOnlyPaths=\/srv\/jiangkong$/mu);
  assert.match(
    service,
    /^ReadWritePaths=\/var\/lib\/jiangkong\/status \/var\/lib\/jiangkong\/reconciliation-watchdog$/mu
  );
  assert.match(service, /^ProtectSystem=strict$/mu);
  assert.match(service, /--execute/u);
  assert.doesNotMatch(service, /\/srv\/jiangkong\/current/u);

  assert.equal(existsSync(RECONCILIATION_ENV_EXAMPLE), true);
  const envExample = readFileSync(RECONCILIATION_ENV_EXAMPLE, "utf8");
  assert.match(envExample, /^DATABASE_URL=/mu);
  assert.match(envExample, /0600 root:root/u);
  assert.match(envExample, /0640 root:jiangkong-reconcile/u);

  const reconTs = readFileSync(DAILY_RECON_TS, "utf8");
  assert.doesNotMatch(reconTs, /AppModule/u);
  assert.match(reconTs, /imports:\s*\[DatabaseModule\]/u);
  assert.match(reconTs, /DailyOperatingReconciliationModule/u);

  const timer = readFileSync(TIMER_UNIT, "utf8");
  assert.match(timer, /^OnCalendar=\*-\*-\* 07:30:00$/mu);
  assert.match(timer, /^Persistent=true$/mu);
  assert.match(timer, /^Unit=jiangkong-daily-reconciliation\.service$/mu);
});

test("writes 0644 receipt and 0755 newly created status dir under restrictive umask (0077/0027) while keeping state private", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-rec-watchdog-mode-"));
  try {
    const initialDirMode = statSync(dir).mode & 0o777;
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const curlLog = join(dir, "curl.jsonl");
    createFakeCurlBin(binDir, curlLog);

    const diffFile = join(dir, "diff.json");
    writeFileSync(
      diffFile,
      makeReconciliationJson({
        overallStatus: "critical",
        summary: "发现 1 个项目存在经营账差异（共 1 处：JGXM-001(1处)）",
        totals: {
          projectsScanned: 6,
          projectsConsistent: 5,
          projectsWithDifferences: 1,
          projectsWithErrors: 0,
          totalFacts: 29,
          totalImpacts: 54,
          totalDifferenceCount: 1,
          criticalSqlViolations: 0,
          warningSqlViolations: 0
        }
      })
    );

    const statusDir = join(dir, "nested", "status");
    const receiptFile = join(statusDir, "daily-reconciliation.json");
    const stateDir = join(dir, "state");

    // 1. Run under UMask=0077 (matching systemd service unit): newly created status dirs must be 0755
    //    and receipt must be 0644 (readable by ubuntu API user), while state dir/file stay 0700/0600.
    const r077 = spawnSync(
      "bash",
      ["-c", 'umask 0077 && exec bash "$@"', "_", WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          SKIP_SYSTEMCTL: "true",
          RECONCILIATION_STATE_DIR: stateDir,
          RECONCILIATION_NOW_EPOCH: "1000",
          RECONCILIATION_FIXTURE_FILE: diffFile,
          RECONCILIATION_FIXTURE_EXIT: "1",
          ALERT_WEBHOOK_URL: "https://example.invalid/webhook-secret"
        }
      }
    );
    assert.equal(r077.status, 1);
    assert.equal(statSync(join(dir, "nested")).mode & 0o777, 0o755);
    assert.equal(statSync(statusDir).mode & 0o777, 0o755);
    assert.equal(statSync(receiptFile).mode & 0o777, 0o644);
    assert.deepEqual(readdirSync(statusDir), ["daily-reconciliation.json"]);
    assert.equal(statSync(stateDir).mode & 0o777, 0o700);
    assert.equal(statSync(join(stateDir, "active-alert.state")).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, initialDirMode);

    // 2. Overwriting a restrictive pre-existing 0600 receipt under UMask=0027 must atomically restore 0644.
    chmodSync(receiptFile, 0o600);
    assert.equal(statSync(receiptFile).mode & 0o777, 0o600);
    const okFile = join(dir, "ok.json");
    writeFileSync(okFile, makeReconciliationJson());

    const r027 = spawnSync(
      "bash",
      ["-c", 'umask 0027 && exec bash "$@"', "_", WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          SKIP_SYSTEMCTL: "true",
          RECONCILIATION_STATE_DIR: stateDir,
          RECONCILIATION_FIXTURE_FILE: okFile,
          RECONCILIATION_FIXTURE_EXIT: "0"
        }
      }
    );
    assert.equal(r027.status, 0, r027.stderr);
    assert.equal(statSync(receiptFile).mode & 0o777, 0o644);
    assert.deepEqual(readdirSync(statusDir), ["daily-reconciliation.json"]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("dry-run writes atomic receipt and never fires alerts even when critical differences are detected", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-rec-watchdog-dry-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const curlLog = join(dir, "curl.jsonl");
    createFakeCurlBin(binDir, curlLog);

    const payloadFile = join(dir, "diff.json");
    writeFileSync(
      payloadFile,
      makeReconciliationJson({
        overallStatus: "critical",
        summary: "发现 1 个项目存在经营账差异（共 2 处：JGXM-001(2处)）",
        totals: {
          projectsScanned: 6,
          projectsConsistent: 5,
          projectsWithDifferences: 1,
          projectsWithErrors: 0,
          totalFacts: 29,
          totalImpacts: 54,
          totalDifferenceCount: 2,
          criticalSqlViolations: 0,
          warningSqlViolations: 0
        },
        projects: [
          {
            projectId: "p1",
            projectCode: "JGXM-001",
            projectName: "一号项目",
            operatingLedgerEffectiveDate: "2026-10-16",
            status: "diff_detected",
            expectedFacts: 8,
            actualFacts: 6,
            expectedImpacts: 16,
            actualImpacts: 12,
            differenceCount: 2,
            differences: [
              {
                kind: "missing_fact",
                sourceType: "expense_claim_payment",
                sourceBusinessId: "ec-9",
                sourceBusinessCode: "BX-2026-009",
                message: "缺少报销实付事实"
              }
            ],
            differencesTruncated: false,
            errorMessage: null,
            durationMs: 30
          }
        ]
      })
    );

    const receiptFile = join(dir, "status", "daily-reconciliation.json");
    const stateDir = join(dir, "state");
    const result = spawnSync(
      "bash",
      [WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile],
      {
        cwd: REPO_ROOT,
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          SKIP_SYSTEMCTL: "true",
          RECONCILIATION_STATE_DIR: stateDir,
          RECONCILIATION_FIXTURE_FILE: payloadFile,
          RECONCILIATION_FIXTURE_EXIT: "1",
          ALERT_WEBHOOK_URL: "https://example.invalid/webhook-secret",
          ALERT_EMAIL_TO: "owner@example.invalid",
          SMTP_USER: "bot@example.invalid",
          SMTP_PASSWORD: "super-secret-smtp-token"
        }
      }
    );

    assert.equal(result.status, 1);
    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(receipt.mode, "dry_run");
    assert.equal(receipt.overallStatus, "critical");
    assert.equal(receipt.totals.totalDifferenceCount, 2);

    // Only the 2 health probes should have called curl; ZERO webhook or SMTP notifications in --dry-run!
    const calls = readCurlLog(curlLog);
    assert.equal(calls.length, 2);
    assert.ok(calls.every((c) => !c.configBody.includes("webhook-secret")));
    assert.ok(calls.every((c) => !c.configBody.includes("super-secret-smtp-token")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("execute mode sends secure webhook & SMTP alerts on diff, suppresses within cooldown, escalates on new diff, and notifies on recovery", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-rec-watchdog-exec-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const curlLog = join(dir, "curl.jsonl");
    createFakeCurlBin(binDir, curlLog);

    const receiptFile = join(dir, "status", "daily-reconciliation.json");
    const stateDir = join(dir, "state");
    const diff1File = join(dir, "diff1.json");
    const diff2File = join(dir, "diff2.json");
    const okFile = join(dir, "ok.json");

    writeFileSync(
      diff1File,
      makeReconciliationJson({
        overallStatus: "critical",
        summary: "发现 1 个项目存在经营账差异（共 1 处：JGXM-001(1处)）",
        totals: {
          projectsScanned: 6,
          projectsConsistent: 5,
          projectsWithDifferences: 1,
          projectsWithErrors: 0,
          totalFacts: 29,
          totalImpacts: 54,
          totalDifferenceCount: 1,
          criticalSqlViolations: 0,
          warningSqlViolations: 0
        },
        projects: [
          {
            projectId: "p1",
            projectCode: "JGXM-001",
            projectName: "一号项目",
            operatingLedgerEffectiveDate: "2026-10-16",
            status: "diff_detected",
            expectedFacts: 7,
            actualFacts: 6,
            expectedImpacts: 14,
            actualImpacts: 12,
            differenceCount: 1,
            differences: [
              {
                kind: "missing_fact",
                sourceType: "expense_claim_payment",
                sourceBusinessId: "ec-1",
                sourceBusinessCode: "BX-2026-001",
                message: "缺少报销实付事实"
              }
            ],
            differencesTruncated: false,
            errorMessage: null,
            durationMs: 25
          }
        ]
      })
    );

    writeFileSync(
      diff2File,
      makeReconciliationJson({
        overallStatus: "critical",
        summary: "发现 1 个项目存在经营账差异（共 3 处：JGXM-001(3处)）",
        totals: {
          projectsScanned: 6,
          projectsConsistent: 5,
          projectsWithDifferences: 1,
          projectsWithErrors: 0,
          totalFacts: 29,
          totalImpacts: 54,
          totalDifferenceCount: 3,
          criticalSqlViolations: 0,
          warningSqlViolations: 0
        },
        projects: [
          {
            projectId: "p1",
            projectCode: "JGXM-001",
            projectName: "一号项目",
            operatingLedgerEffectiveDate: "2026-10-16",
            status: "diff_detected",
            expectedFacts: 9,
            actualFacts: 6,
            expectedImpacts: 18,
            actualImpacts: 12,
            differenceCount: 3,
            differences: [],
            differencesTruncated: false,
            errorMessage: null,
            durationMs: 25
          }
        ]
      })
    );
    writeFileSync(okFile, makeReconciliationJson());

    const baseEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      SKIP_SYSTEMCTL: "true",
      RECONCILIATION_STATE_DIR: stateDir,
      RECONCILIATION_ALERT_COOLDOWN_SECONDS: "43200",
      ALERT_WEBHOOK_URL: "https://example.invalid/webhook-secret",
      ALERT_EMAIL_TO: "owner@example.invalid",
      SMTP_USER: "bot@example.invalid",
      SMTP_PASSWORD: "super-secret-smtp-token"
    };

    // 1. First diff at t=1000 -> fires BOTH webhook & SMTP (secrets only inside --config, NEVER in argv!)
    const r1 = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_NOW_EPOCH: "1000",
        RECONCILIATION_FIXTURE_FILE: diff1File,
        RECONCILIATION_FIXTURE_EXIT: "1"
      }
    });
    assert.equal(r1.status, 1);
    const calls1 = readCurlLog(curlLog);
    assert.equal(calls1.length, 4); // 2 health + 1 webhook + 1 smtp
    const webhookCall = calls1[2];
    const smtpCall = calls1[3];
    assert.ok(!webhookCall.args.join(" ").includes("webhook-secret"));
    assert.match(webhookCall.configBody, /webhook-secret/u);
    assert.match(webhookCall.dataPayload, /JGXM-001/u);
    assert.ok(!smtpCall.args.join(" ").includes("super-secret-smtp-token"));
    assert.match(smtpCall.configBody, /super-secret-smtp-token/u);
    assert.match(smtpCall.stdinBody, /JGXM-001/u);

    // 2. Identical diff at t=2000 (within 43200s cooldown) -> suppressed!
    const r2 = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_NOW_EPOCH: "2000",
        RECONCILIATION_FIXTURE_FILE: diff1File,
        RECONCILIATION_FIXTURE_EXIT: "1"
      }
    });
    assert.equal(r2.status, 1);
    assert.match(r2.stderr, /suppressed during cooldown/u);
    assert.equal(readCurlLog(curlLog).length, 6); // only 2 more health probes, 0 alerts

    // 3. Diff count increases (1 -> 3) at t=2100 -> new fingerprint alerts immediately!
    const r3 = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_NOW_EPOCH: "2100",
        RECONCILIATION_FIXTURE_FILE: diff2File,
        RECONCILIATION_FIXTURE_EXIT: "1"
      }
    });
    assert.equal(r3.status, 1);
    assert.equal(readCurlLog(curlLog).length, 10); // 2 health + 2 alerts

    // 4. Recovery (0 diffs) at t=3000 -> fires recovery notification and clears active alert state!
    const r4 = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_NOW_EPOCH: "3000",
        RECONCILIATION_FIXTURE_FILE: okFile,
        RECONCILIATION_FIXTURE_EXIT: "0"
      }
    });
    assert.equal(r4.status, 0);
    const calls4 = readCurlLog(curlLog);
    assert.equal(calls4.length, 14); // 2 health + 2 recovery notifications
    assert.match(calls4[12].dataPayload, /已全部恢复正常/u);

    // 5. Subsequent healthy run at t=4000 -> stays silent!
    const r5 = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_NOW_EPOCH: "4000",
        RECONCILIATION_FIXTURE_FILE: okFile,
        RECONCILIATION_FIXTURE_EXIT: "0"
      }
    });
    assert.equal(r5.status, 0);
    assert.equal(readCurlLog(curlLog).length, 16); // only 2 health probes, 0 alerts
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("execute mode alerts on runtime health failure even if reconciliation reports 0 diffs", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-rec-watchdog-health-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const curlLog = join(dir, "curl.jsonl");
    createFakeCurlBin(binDir, curlLog, { failHealthUrl: "http://127.0.0.1:3000/health/readiness" });

    const okFile = join(dir, "ok.json");
    writeFileSync(okFile, makeReconciliationJson());
    const receiptFile = join(dir, "status", "daily-reconciliation.json");

    const res = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        SKIP_SYSTEMCTL: "true",
        RECONCILIATION_STATE_DIR: join(dir, "state"),
        RECONCILIATION_FIXTURE_FILE: okFile,
        RECONCILIATION_FIXTURE_EXIT: "0",
        ALERT_WEBHOOK_URL: "https://example.invalid/webhook-secret"
      }
    });

    assert.equal(res.status, 1);
    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(receipt.overallStatus, "critical");
    assert.equal(receipt.runtimeHealthStatus, "failed");
    const calls = readCurlLog(curlLog);
    assert.equal(calls.length, 3); // 2 health probes + 1 webhook alert
    assert.match(calls[2].dataPayload, /API 数据库就绪探针失败/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("rejects symlink/invalid fixture inputs and non-https ALERT_WEBHOOK_URL while supporting fixture exit=2", () => {
  const dir = mkdtempSync(join(tmpdir(), "jg-rec-watchdog-validate-"));
  try {
    const binDir = join(dir, "bin");
    mkdirSync(binDir, { recursive: true });
    const curlLog = join(dir, "curl.jsonl");
    createFakeCurlBin(binDir, curlLog);

    const okFile = join(dir, "ok.json");
    writeFileSync(okFile, makeReconciliationJson());
    const symlinkFixture = join(dir, "ok-link.json");
    symlinkSync(okFile, symlinkFixture);
    const receiptFile = join(dir, "status", "daily-reconciliation.json");

    const baseEnv = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      SKIP_SYSTEMCTL: "true",
      SKIP_HEALTH_PROBES: "true",
      RECONCILIATION_STATE_DIR: join(dir, "state")
    };

    const symRes = spawnSync("bash", [WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...baseEnv, RECONCILIATION_FIXTURE_FILE: symlinkFixture }
    });
    assert.equal(symRes.status, 2);
    assert.match(symRes.stderr, /RECONCILIATION_FIXTURE_FILE/u);

    const badExitRes = spawnSync("bash", [WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...baseEnv, RECONCILIATION_FIXTURE_FILE: okFile, RECONCILIATION_FIXTURE_EXIT: "9" }
    });
    assert.equal(badExitRes.status, 2);
    assert.match(badExitRes.stderr, /RECONCILIATION_FIXTURE_EXIT/u);

    const badInjectExit = spawnSync("bash", [WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: { ...baseEnv, RECONCILIATION_FIXTURE_FILE: okFile, RECONCILIATION_FIXTURE_EXIT: "0;id" }
    });
    assert.equal(badInjectExit.status, 2);

    const httpWebhookRes = spawnSync("bash", [WATCHDOG_SCRIPT, "--execute", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_FIXTURE_FILE: okFile,
        RECONCILIATION_FIXTURE_EXIT: "0",
        ALERT_WEBHOOK_URL: "http://example.invalid/insecure-webhook"
      }
    });
    assert.equal(httpWebhookRes.status, 2);
    assert.match(httpWebhookRes.stderr, /https:\/\//u);

    // Valid fixture exit=2 simulates reconciliation runner failure -> critical receipt, exit 1
    const runnerFailRes = spawnSync("bash", [WATCHDOG_SCRIPT, "--dry-run", "--receipt-file", receiptFile], {
      cwd: REPO_ROOT,
      encoding: "utf8",
      env: {
        ...baseEnv,
        RECONCILIATION_FIXTURE_FILE: okFile,
        RECONCILIATION_FIXTURE_EXIT: "2"
      }
    });
    assert.equal(runnerFailRes.status, 1);
    const receipt = JSON.parse(readFileSync(receiptFile, "utf8"));
    assert.equal(receipt.overallStatus, "critical");
    assert.match(receipt.summary, /exit=2/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
