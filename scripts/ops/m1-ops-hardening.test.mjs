import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, symlink, utimes, writeFile } from "node:fs/promises";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(SCRIPT_DIR, "..", "..");
const PRUNE_SCRIPT = join(REPO_ROOT, "deploy", "ops", "prune-old-releases.sh");
const HEALTH_SCRIPT = join(SCRIPT_DIR, "check-runtime-health.sh");
const DEPLOY_SCRIPT = join(SCRIPT_DIR, "deploy-production-server.sh");
const BLUE_GREEN_DEPLOY_SCRIPT = join(REPO_ROOT, "deploy", "blue-green", "deploy-blue-green.sh");
const LOGROTATE_CONF = join(REPO_ROOT, "deploy", "logrotate", "jiangkong.conf.example");
const OWNER_PSQL_SCRIPT = join(SCRIPT_DIR, "operating-ledger-owner-psql.sh");

async function createTempDir(prefix) {
  return mkdtemp(join(tmpdir(), prefix));
}

async function setMtime(path, epochSeconds) {
  const date = new Date(epochSeconds * 1000);
  await utimes(path, date, date);
}

async function exists(path) {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

test("prune-old-releases.sh defaults to dry-run, prunes excess on --apply, and protects active symlink targets", async () => {
  const root = await createTempDir("jg-prune-test-");
  const appsDir = join(root, "apps");
  const releasesDir = join(root, "releases");
  await mkdir(join(appsDir, "api"), { recursive: true });
  await mkdir(join(appsDir, "web-admin"), { recursive: true });
  await mkdir(releasesDir, { recursive: true });

  try {
    const evidences = [
      join(root, ".deploy-evidence.old1"),
      join(root, ".deploy-evidence.old2"),
      join(root, ".deploy-evidence.mid3"),
      join(root, ".deploy-evidence.new4")
    ];
    for (let i = 0; i < evidences.length; i += 1) {
      await mkdir(evidences[i]);
      await setMtime(evidences[i], 1_700_000_000 + i * 100);
    }

    const rollbacks = [
      join(appsDir, ".rollback-20261201-a"),
      join(appsDir, ".rollback-20261202-b"),
      join(appsDir, ".rollback-20261203-c")
    ];
    for (let i = 0; i < rollbacks.length; i += 1) {
      await mkdir(rollbacks[i]);
      await setMtime(rollbacks[i], 1_700_000_000 + i * 100);
    }

    const activeRelease = join(releasesDir, "rel-001-active");
    const staleRelease = join(releasesDir, "rel-002-stale");
    const newerRelease = join(releasesDir, "rel-003-newer");
    const newestRelease = join(releasesDir, "rel-004-newest");
    await mkdir(activeRelease);
    await mkdir(staleRelease);
    await mkdir(newerRelease);
    await mkdir(newestRelease);
    await setMtime(activeRelease, 1_700_000_010); // oldest, but symlink target of current!
    await setMtime(staleRelease, 1_700_000_020);
    await setMtime(newerRelease, 1_700_000_030);
    await setMtime(newestRelease, 1_700_000_040);
    await symlink(activeRelease, join(root, "current"));

    // 1. Default --dry-run must NOT delete anything.
    const pruneEnv = { ...process.env, PRUNE_SERVICE_NAME: "" };
    const dryRun = spawnSync(
      "bash",
      [PRUNE_SCRIPT, "--root", root, "--apps-dir", appsDir, "--keep", "2", "--protect", evidences[0]],
      { encoding: "utf8", env: pruneEnv }
    );
    assert.equal(dryRun.status, 0, dryRun.stderr);
    assert.match(dryRun.stdout, /\[dry-run\] would remove/u);
    for (const dir of [...evidences, ...rollbacks, activeRelease, staleRelease]) {
      assert.equal(await exists(dir), true, `dry-run must keep ${dir}`);
    }

    // 2. --apply removes ONLY excess unprotected entries.
    const apply = spawnSync(
      "bash",
      [PRUNE_SCRIPT, "--apply", "--root", root, "--apps-dir", appsDir, "--keep", "2", "--protect", evidences[0]],
      { encoding: "utf8", env: pruneEnv }
    );
    assert.equal(apply.status, 0, apply.stderr);
    // Protected oldest evidence + newest evidence kept; excess old2 & mid3 trimmed depending on keep=2
    assert.equal(await exists(evidences[0]), true, "explicitly protected evidence must be kept");
    assert.equal(await exists(evidences[3]), true, "newest evidence must be kept");
    assert.equal(await exists(evidences[1]), false, "stale unprotected evidence must be removed");
    assert.equal(await exists(rollbacks[0]), false, "oldest rollback must be removed");
    assert.equal(await exists(rollbacks[1]), true, "recent rollback #2 must be kept");
    assert.equal(await exists(rollbacks[2]), true, "newest rollback #1 must be kept");
    assert.equal(await exists(activeRelease), true, "active current symlink target must NEVER be deleted");
    assert.equal(await exists(staleRelease), false, "stale unprotected release must be removed");
    assert.equal(await exists(newestRelease), true, "newest release must be kept");
    assert.equal(await exists(join(appsDir, "api")), true, "active api runtime must be kept");
    assert.equal(await exists(join(appsDir, "web-admin")), true, "active web runtime must be kept");

    // 3. Rejects unsafe root paths.
    const unsafe = spawnSync("bash", [PRUNE_SCRIPT, "--root", "/", "--apps-dir", appsDir], {
      encoding: "utf8"
    });
    assert.notEqual(unsafe.status, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("prune-old-releases.sh protects live systemd MainPID /proc/<pid>/cwd and WorkingDirectory targets", async () => {
  const root = await createTempDir("jg-prune-systemd-test-");
  const appsDir = join(root, "apps");
  const releasesDir = join(root, "releases");
  const fakeBin = join(root, "bin");
  const fakeProc = join(root, "proc");
  await mkdir(join(appsDir, "api"), { recursive: true });
  await mkdir(join(appsDir, "web-admin"), { recursive: true });
  await mkdir(releasesDir, { recursive: true });
  await mkdir(fakeBin, { recursive: true });
  await mkdir(join(fakeProc, "4242"), { recursive: true });

  try {
    const pidCwdRelease = join(releasesDir, "rel-001-live-pid-cwd");
    const workDirRelease = join(releasesDir, "rel-002-live-workdir");
    const staleRelease = join(releasesDir, "rel-003-stale");
    const newestRelease = join(releasesDir, "rel-004-newest");
    for (const [index, dir] of [pidCwdRelease, workDirRelease, staleRelease, newestRelease].entries()) {
      await mkdir(dir, { recursive: true });
      await setMtime(dir, 1_700_000_000 + index * 100);
    }
    await symlink(pidCwdRelease, join(fakeProc, "4242", "cwd"));

    const fakeSystemctl = join(fakeBin, "systemctl");
    await writeFile(
      fakeSystemctl,
      `#!/usr/bin/env bash
set -euo pipefail
if [[ "$*" == *"WorkingDirectory"* ]]; then
  printf '%s\\n' "${workDirRelease}"
  exit 0
fi
if [[ "$*" == *"MainPID"* ]]; then
  printf '4242\\n'
  exit 0
fi
exit 1
`,
      { mode: 0o755 }
    );

    const apply = spawnSync(
      "bash",
      [PRUNE_SCRIPT, "--apply", "--root", root, "--apps-dir", appsDir, "--keep", "1"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          PRUNE_SERVICE_NAME: "jiangkong-api",
          PRUNE_PROC_ROOT: fakeProc
        }
      }
    );
    assert.equal(apply.status, 0, apply.stderr);
    assert.equal(await exists(pidCwdRelease), true, "live systemd MainPID /proc/<pid>/cwd release must be protected");
    assert.equal(await exists(workDirRelease), true, "live systemd WorkingDirectory release must be protected");
    assert.equal(await exists(staleRelease), false, "unprotected stale release must be removed");
    assert.equal(await exists(newestRelease), true, "newest release must be kept");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("check-runtime-health.sh deduplicates alerts, sends recovery notice, and keeps SMTP password off argv", async () => {
  const root = await createTempDir("jg-health-test-");
  const fakeBin = join(root, "bin");
  const stateDir = join(root, "state");
  const curlLog = join(root, "curl.log");
  const smtpSecret = "SUPER_SECRET_SMTP_PASS_999";
  await mkdir(fakeBin, { recursive: true });

  try {
    // Fake curl records full argv + config contents + stdin to verify zero plaintext secret on argv.
    const fakeCurl = join(fakeBin, "curl");
    await writeFile(
      fakeCurl,
      `#!/usr/bin/env bash
set -euo pipefail
printf 'ARGV:%s\\n' "$*" >> "${curlLog}"
if [[ "$*" == *"${smtpSecret}"* ]]; then
  echo "LEAKED_SECRET_ON_ARGV" >> "${curlLog}"
  exit 99
fi
for ((i=1; i<=$#; i++)); do
  arg="\${!i}"
  if [[ "$arg" == "--config" ]]; then
    next=$((i+1))
    cfg="\${!next}"
    printf 'CONFIG_MODE:%s\\n' "$(stat -c '%a' "$cfg" 2>/dev/null || stat -f '%Lp' "$cfg")" >> "${curlLog}"
    if grep -Fq "${smtpSecret}" "$cfg"; then
      printf 'CONFIG_HAS_SECRET:yes\\n' >> "${curlLog}"
    fi
    cat >/dev/null || true
    printf 'MAIL_SENT\\n' >> "${curlLog}"
    exit 0
  fi
done
if [[ "$*" == *"/health/readiness"* && "\${FAKE_READINESS_OK:-true}" != "true" ]]; then
  exit 22
fi
if [[ "$*" == *"/health"* && "$*" != *"/health/readiness"* && "\${FAKE_LIVENESS_OK:-true}" != "true" ]]; then
  exit 22
fi
printf '{"status":"ok"}\\n'
`,
      { mode: 0o755 }
    );

    const fakeDf = join(fakeBin, "df");
    await writeFile(
      fakeDf,
      `#!/usr/bin/env bash
printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/vda1 100 40 60 40%% /\\n'
`,
      { mode: 0o755 }
    );

    // Stub systemctl & journalctl so Linux CI runners (which have /usr/bin/systemctl) do not fail on missing jiangkong-api unit.
    const fakeSystemctl = join(fakeBin, "systemctl");
    await writeFile(fakeSystemctl, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });
    const fakeJournalctl = join(fakeBin, "journalctl");
    await writeFile(fakeJournalctl, "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });

    const baseEnv = {
      ...process.env,
      PATH: `${fakeBin}:/usr/bin:/bin`,
      RUNTIME_HEALTH_STATE_DIR: stateDir,
      RUNTIME_HEALTH_ALERT_COOLDOWN_SECONDS: "3600",
      ALERT_EMAIL_TO: "owner@example.com",
      SMTP_USER: "bot@example.com",
      SMTP_PASSWORD: smtpSecret,
      SMTP_URL: "smtps://smtp.example.com:465"
    };

    // 1. First failure triggers exactly one SMTP alert via --config (zero secret on argv).
    const firstFail = spawnSync("bash", [HEALTH_SCRIPT], {
      env: { ...baseEnv, FAKE_READINESS_OK: "false", RUNTIME_HEALTH_NOW_EPOCH: "1700000100" },
      encoding: "utf8"
    });
    assert.equal(firstFail.status, 1);
    let logContent = await readFile(curlLog, "utf8");
    assert.doesNotMatch(logContent, /LEAKED_SECRET_ON_ARGV/u);
    assert.doesNotMatch(logContent, /--user/u);
    assert.match(logContent, /CONFIG_MODE:600/u);
    assert.match(logContent, /CONFIG_HAS_SECRET:yes/u);
    assert.equal((logContent.match(/^MAIL_SENT$/gmu) ?? []).length, 1);

    // 2. Same failure within cooldown is suppressed (still 1 email sent).
    const secondFail = spawnSync("bash", [HEALTH_SCRIPT], {
      env: { ...baseEnv, FAKE_READINESS_OK: "false", RUNTIME_HEALTH_NOW_EPOCH: "1700000400" },
      encoding: "utf8"
    });
    assert.equal(secondFail.status, 1);
    assert.match(secondFail.stderr, /suppressed during cooldown/u);
    logContent = await readFile(curlLog, "utf8");
    assert.equal((logContent.match(/^MAIL_SENT$/gmu) ?? []).length, 1);

    // 3. Different failure fingerprint (both liveness + readiness failing) notifies immediately!
    const changedFail = spawnSync("bash", [HEALTH_SCRIPT], {
      env: {
        ...baseEnv,
        FAKE_LIVENESS_OK: "false",
        FAKE_READINESS_OK: "false",
        RUNTIME_HEALTH_NOW_EPOCH: "1700000500"
      },
      encoding: "utf8"
    });
    assert.equal(changedFail.status, 1);
    logContent = await readFile(curlLog, "utf8");
    assert.equal((logContent.match(/^MAIL_SENT$/gmu) ?? []).length, 2);

    // 4. Recovery back to healthy sends recovery email and clears active-alert.state.
    const recovered = spawnSync("bash", [HEALTH_SCRIPT], {
      env: { ...baseEnv, FAKE_LIVENESS_OK: "true", FAKE_READINESS_OK: "true" },
      encoding: "utf8"
    });
    assert.equal(recovered.status, 0, recovered.stderr);
    assert.match(recovered.stdout, /runtime health ok/u);
    logContent = await readFile(curlLog, "utf8");
    assert.equal((logContent.match(/^MAIL_SENT$/gmu) ?? []).length, 3);
    assert.equal(await exists(join(stateDir, "active-alert.state")), false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("deploy-production-server.sh external canary verifies homepage JS 200, readiness 200, and unauth 401 defense", async () => {
  let state = {
    jsStatus: 200,
    readinessStatus: 200,
    readinessBody: JSON.stringify({ status: "ready" }),
    authStatus: 401
  };

  const server = http.createServer((req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end('<!doctype html><script type="module" src="/assets/index-ABC123.js"></script>');
      return;
    }
    if (req.url === "/assets/index-ABC123.js") {
      res.writeHead(state.jsStatus, { "Content-Type": "application/javascript" });
      res.end("console.log('ok');");
      return;
    }
    if (req.url === "/api/health/readiness") {
      res.writeHead(state.readinessStatus, { "Content-Type": "application/json" });
      res.end(state.readinessBody);
      return;
    }
    if (req.url === "/api/contracts") {
      res.writeHead(state.authStatus, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ statusCode: state.authStatus }));
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  // Extract run_external_canary function body cleanly and execute it against the real local HTTP server.
  const deploySource = await readFile(DEPLOY_SCRIPT, "utf8");
  const start = deploySource.indexOf("run_external_canary() {");
  const end = deploySource.indexOf("\nprune_old_deploy_snapshots() {", start);
  assert.ok(start > 0 && end > start, "run_external_canary function must exist in deploy-production-server.sh");
  const canaryFn = deploySource.slice(start, end);

  const runCanary = () =>
    new Promise((resolve, reject) => {
      const child = spawn("bash", ["-euo", "pipefail", "-c", `${canaryFn}\nrun_external_canary`], {
        env: {
          ...process.env,
          EXTERNAL_CANARY_ENABLED: "true",
          EXTERNAL_CANARY_BASE_URL: baseUrl,
          EXTERNAL_CANARY_READINESS_PATH: "/api/health/readiness",
          EXTERNAL_CANARY_AUTH_CHECK_PATH: "/api/contracts",
          EXTERNAL_CANARY_TIMEOUT_SECONDS: "5",
          DEPLOY_WEB: "true"
        }
      });
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk) => {
        stdout += String(chunk);
      });
      child.stderr.on("data", (chunk) => {
        stderr += String(chunk);
      });
      child.on("error", reject);
      child.on("close", (status) => resolve({ status, stdout, stderr }));
    });

  try {
    // 1. Healthy canary passes.
    const passResult = await runCanary();
    assert.equal(passResult.status, 0, passResult.stderr);
    assert.match(passResult.stdout, /External canary passed/u);

    // 2. Broken 401 auth defense (returns 200) MUST fail with clear Chinese rollback reason.
    state = { ...state, authStatus: 200 };
    const authFail = await runCanary();
    assert.notEqual(authFail.status, 0);
    assert.match(authFail.stderr, /预期 401.*自动回滚/u);

    // 3. Missing entry JS (404) MUST fail with clear Chinese rollback reason.
    state = { ...state, authStatus: 401, jsStatus: 404 };
    const jsFail = await runCanary();
    assert.notEqual(jsFail.status, 0);
    assert.match(jsFail.stderr, /新版入口脚本.*404.*自动回滚/u);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("Gitleaks and weekly pnpm audit workflows have valid structure and least-privilege permissions", async () => {
  const secretScan = await readFile(join(REPO_ROOT, ".github/workflows/secret-scan.yml"), "utf8");
  const weeklyAudit = await readFile(join(REPO_ROOT, ".github/workflows/weekly-security-audit.yml"), "utf8");

  assert.match(secretScan, /permissions:\n\s+contents:\s+read/u);
  assert.match(secretScan, /pull_request:/u);
  assert.match(secretScan, /gitleaks git/u);
  assert.match(secretScan, /sha256sum -c/u);

  assert.match(weeklyAudit, /permissions:\n\s+contents:\s+read/u);
  assert.match(weeklyAudit, /schedule:/u);
  assert.match(weeklyAudit, /cron:\s*"0 1 \* \* 1"/u);
  assert.match(weeklyAudit, /node-version:\s*22\b/u);
  assert.doesNotMatch(weeklyAudit, /node-version:\s*20\b/u);
  assert.match(weeklyAudit, /pnpm audit --prod --audit-level high/u);

  // Verify YAML parses cleanly with python3 if PyYAML is installed (or ruby YAML on macOS/Ubuntu).
  const rubyCheck = spawnSync(
    "ruby",
    [
      "-ryaml",
      "-e",
      'ARGV.each { |f| YAML.safe_load(File.read(f), permitted_classes: [], aliases: true) }',
      join(REPO_ROOT, ".github/workflows/secret-scan.yml"),
      join(REPO_ROOT, ".github/workflows/weekly-security-audit.yml")
    ],
    { encoding: "utf8" }
  );
  if (rubyCheck.error?.code !== "ENOENT") {
    assert.equal(rubyCheck.status, 0, rubyCheck.stderr);
  }
});

test("prune-old-releases.sh protects blue-green slots/state/systemd units and tolerates a-w & unremovable entries", async () => {
  const root = await createTempDir("jg-prune-bg-test-");
  const appsDir = join(root, "apps");
  const releasesDir = join(root, "releases");
  const slotsDir = join(root, "slots");
  const stateDir = join(root, "state");
  const fakeBin = join(root, "bin");
  await mkdir(join(appsDir, "api"), { recursive: true });
  await mkdir(join(appsDir, "web-admin"), { recursive: true });
  await mkdir(releasesDir, { recursive: true });
  await mkdir(slotsDir, { recursive: true });
  await mkdir(stateDir, { recursive: true });
  await mkdir(fakeBin, { recursive: true });

  try {
    const slot3000Release = join(releasesDir, "rel-001-slot3000");
    const slot3001Release = join(releasesDir, "rel-002-slot3001");
    const currentWebRelease = join(releasesDir, "rel-003-curweb");
    const currentStateRelease = join(releasesDir, "rel-004-curstate");
    const prevStateRelease = join(releasesDir, "rel-005-prevstate");
    const systemd3000Release = join(releasesDir, "rel-006-systemd3000");
    const systemd3001Release = join(releasesDir, "rel-007-systemd3001");
    const staleImmutableRelease = join(releasesDir, "rel-008-stale-aw");
    const newestRelease = join(releasesDir, "rel-009-newest");

    for (const [idx, dir] of [
      slot3000Release,
      slot3001Release,
      currentWebRelease,
      currentStateRelease,
      prevStateRelease,
      systemd3000Release,
      systemd3001Release,
      staleImmutableRelease,
      newestRelease
    ].entries()) {
      await mkdir(join(dir, "web-admin"), { recursive: true });
      await writeFile(join(dir, "web-admin", "index.html"), "<html></html>\n");
      await setMtime(dir, 1_700_000_000 + idx * 100);
    }

    // Make staleImmutableRelease deeply read-only (a-w) like deploy-blue-green.sh does
    await chmod(join(staleImmutableRelease, "web-admin", "index.html"), 0o444);
    await chmod(join(staleImmutableRelease, "web-admin"), 0o555);
    await chmod(staleImmutableRelease, 0o555);

    await symlink(slot3000Release, join(slotsDir, "3000"));
    await symlink(slot3001Release, join(slotsDir, "3001"));
    await symlink(join(currentWebRelease, "web-admin"), join(root, "current-web"));
    await writeFile(join(stateDir, "current-release.json"), JSON.stringify({ releaseDir: currentStateRelease }));
    await writeFile(join(stateDir, "previous-release.json"), JSON.stringify({ releaseDir: prevStateRelease }));

    // Legacy .deploy-evidence.* entries: simulate an unremovable root-owned one + an older removable one
    const legacyUnremovable = join(root, ".deploy-evidence.legacy-root-owned");
    const legacyRemovable = join(root, ".deploy-evidence.old-removable");
    const newestEvidence = join(root, ".deploy-evidence.newest");
    await mkdir(legacyUnremovable);
    await mkdir(legacyRemovable);
    await mkdir(newestEvidence);
    await setMtime(legacyRemovable, 1_700_000_010);
    await setMtime(legacyUnremovable, 1_700_000_050);
    await setMtime(newestEvidence, 1_700_000_200);

    const fakeSystemctl = join(fakeBin, "systemctl");
    await writeFile(
      fakeSystemctl,
      `#!/usr/bin/env bash
if [[ "$*" == *"WorkingDirectory"* && "$*" == *"jiangkong-api@3000.service"* ]]; then
  printf '%s\\n' ${JSON.stringify(systemd3000Release)}
  exit 0
fi
if [[ "$*" == *"WorkingDirectory"* && "$*" == *"jiangkong-api@3001.service"* ]]; then
  printf '%s\\n' ${JSON.stringify(systemd3001Release)}
  exit 0
fi
exit 1
`,
      { mode: 0o755 }
    );

    const realRm = "/bin/rm";
    const fakeRm = join(fakeBin, "rm");
    await writeFile(
      fakeRm,
      `#!/usr/bin/env bash
for arg in "$@"; do
  if [[ "$arg" == *"legacy-root-owned"* ]]; then
    echo "rm: cannot remove '$arg': Permission denied" >&2
    exit 1
  fi
done
exec ${realRm} "$@"
`,
      { mode: 0o755 }
    );

    const res = spawnSync(
      "bash",
      [PRUNE_SCRIPT, "--apply", "--root", root, "--apps-dir", appsDir, "--keep", "1"],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
          PRUNE_SERVICE_NAME: "jiangkong-api"
        }
      }
    );
    assert.equal(res.status, 0, res.stderr);
    assert.match(res.stderr, /\[warn\].*legacy-root-owned/u);
    assert.equal(await exists(legacyUnremovable), true);
    assert.equal(await exists(legacyRemovable), false, "subsequent removable evidence must still be deleted");
    assert.equal(await exists(newestEvidence), true);

    for (const protectedDir of [
      slot3000Release,
      slot3001Release,
      currentWebRelease,
      currentStateRelease,
      prevStateRelease,
      systemd3000Release,
      systemd3001Release,
      newestRelease
    ]) {
      assert.equal(await exists(protectedDir), true, `protected release must remain: ${protectedDir}`);
    }
    assert.equal(await exists(staleImmutableRelease), false, "stale a-w release must be pruned after chmod u+w");
  } finally {
    spawnSync("chmod", ["-R", "u+w", root]);
    await rm(root, { recursive: true, force: true });
  }
});

test("logrotate policy separates su directives per log path and avoids copytruncate + create conflict", async () => {
  const conf = await readFile(LOGROTATE_CONF, "utf8");
  assert.match(conf, /\/var\/log\/jiangkong-\*\.log\s*\{[\s\S]*?su root adm/u);
  assert.match(conf, /\/var\/log\/jiangkong\/\*\.log\s*\{[\s\S]*?su ubuntu ubuntu/u);
  assert.match(conf, /^\s*copytruncate$/mu);
  assert.doesNotMatch(conf, /^\s*create\b/mu);
});

test("deploy-blue-green.sh enforces umask 077, mktemp, mandatory .sha256, dry-run without run_priv, and immutable chown before migrations", async () => {
  const bgSource = await readFile(BLUE_GREEN_DEPLOY_SCRIPT, "utf8");
  assert.match(bgSource, /^umask 077$/mu);
  assert.doesNotMatch(bgSource, /\.(?:tmp|restore)\.\$\$/u);
  assert.match(bgSource, /chown -R root:root "\$target_release_dir"/u);

  const workDir = await createTempDir("jg-bg-sec-test-");
  try {
    const srcRoot = join(workDir, "src");
    const relRoot = join(srcRoot, "release");
    await mkdir(join(relRoot, "api", "dist"), { recursive: true });
    await mkdir(join(relRoot, "api", "prisma", "migrations", "20260101000000_init"), { recursive: true });
    await mkdir(join(relRoot, "web-admin", "dist"), { recursive: true });
    await mkdir(join(relRoot, "scripts", "ops"), { recursive: true });
    await writeFile(join(relRoot, "api", "dist", "main.js"), "console.log('ok');\n");
    await writeFile(join(relRoot, "api", "prisma", "schema.prisma"), 'datasource db { provider = "postgresql" }\n');
    await writeFile(
      join(relRoot, "api", "prisma", "migrations", "20260101000000_init", "migration.sql"),
      "-- init\n"
    );
    await writeFile(join(relRoot, "web-admin", "dist", "index.html"), "<html>ok</html>\n");
    await writeFile(
      join(relRoot, "scripts", "ops", "private-libpq-service.mjs"),
      "throw new Error('must not run in dry-run');\n"
    );
    await writeFile(
      join(relRoot, "release-manifest.json"),
      JSON.stringify({
        schemaVersion: 1,
        releaseId: "20261213T000000Z-sectest",
        gitSha: "0123456789abcdef0123456789abcdef01234567",
        platform: process.platform,
        arch: process.arch,
        migrationCount: 384
      })
    );

    const sha256Hex = (buf) => createHash("sha256").update(buf).digest("hex");
    const relFiles = [
      "api/dist/main.js",
      "api/prisma/migrations/20260101000000_init/migration.sql",
      "api/prisma/schema.prisma",
      "release-manifest.json",
      "scripts/ops/private-libpq-service.mjs",
      "web-admin/dist/index.html"
    ];
    const sums = [];
    for (const relPath of relFiles) {
      sums.push(`${sha256Hex(await readFile(join(relRoot, relPath)))}  ./${relPath}`);
    }
    await writeFile(join(relRoot, "SHA256SUMS"), `${sums.join("\n")}\n`);

    const bundlePath = join(workDir, "bundle.tar.gz");
    const tarRes = spawnSync("tar", ["-czf", bundlePath, "-C", srcRoot, "release"], { encoding: "utf8" });
    assert.equal(tarRes.status, 0, tarRes.stderr);

    const baseDir = join(workDir, "srv");
    const stateDir = join(baseDir, "state");
    const nginxDir = join(workDir, "nginx");
    const fakeBin = join(workDir, "bin");
    const sudoLog = join(workDir, "sudo.log");
    const dbMigEnv = join(workDir, "db-migration.env");
    await mkdir(stateDir, { recursive: true });
    await mkdir(nginxDir, { recursive: true });
    await mkdir(fakeBin, { recursive: true });
    await writeFile(dbMigEnv, "DATABASE_MIGRATION_URL=postgresql://owner:pass@127.0.0.1:5432/db\n", { mode: 0o600 });
    await writeFile(join(stateDir, "current-release.json"), JSON.stringify({ migrationCount: 383 }));
    await writeFile(join(nginxDir, "upstream.conf"), "upstream jiangkong_api_active { server 127.0.0.1:3000; }\n");
    await writeFile(
      join(nginxDir, "site.conf"),
      "127.0.0.1:18732 /jxc/ /jxc/api/v1/sso/callback\n"
    );
    await writeFile(sudoLog, "");

    const fakeSudo = join(fakeBin, "sudo");
    await writeFile(
      fakeSudo,
      `#!/usr/bin/env bash
printf '%s\\n' "$*" >> ${JSON.stringify(sudoLog)}
exit 99
`,
      { mode: 0o755 }
    );

    const env = {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
      JIANGKONG_BASE_DIR: baseDir,
      RELEASES_DIR: join(baseDir, "releases"),
      SLOTS_DIR: join(baseDir, "slots"),
      STATE_DIR: stateDir,
      CURRENT_WEB_LINK: join(baseDir, "current-web"),
      SLOT_ENV_DIR: join(workDir, "slot-env"),
      NGINX_UPSTREAM_CONF: join(nginxDir, "upstream.conf"),
      NGINX_SITE_CONF: join(nginxDir, "site.conf"),
      DATABASE_MIGRATION_ENV_FILE: dbMigEnv,
      MIN_FREE_DISK_MIB: "1",
      USE_SUDO: "auto"
    };

    // 1. Missing external .sha256 MUST fail closed before extraction
    const missingSha = spawnSync("bash", [BLUE_GREEN_DEPLOY_SCRIPT, "--dry-run", "--bundle", bundlePath], {
      env,
      encoding: "utf8"
    });
    assert.notEqual(missingSha.status, 0);
    assert.match(missingSha.stderr, /\.sha256/u);

    // 2. Valid external .sha256 in --dry-run MUST NOT invoke sudo/run_priv even when db-migration.env exists!
    const bundleDigest = sha256Hex(await readFile(bundlePath));
    await writeFile(`${bundlePath}.sha256`, `${bundleDigest}  bundle.tar.gz\n`);
    const dryOk = spawnSync("bash", [BLUE_GREEN_DEPLOY_SCRIPT, "--dry-run", "--bundle", bundlePath], {
      env,
      encoding: "utf8"
    });
    assert.equal(dryOk.status, 0, dryOk.stderr);
    assert.match(dryOk.stdout, /pendingMigrations=true/u);
    assert.equal(await readFile(sudoLog, "utf8"), "");

    // 3. Ordering check: immutable $target_release_dir + chown + chmod a-w occurs BEFORE detect_pending_migrations
    const idxChown = bgSource.indexOf('chown -R root:root "$target_release_dir"');
    const idxChmod = bgSource.indexOf('chmod -R a-w "$target_release_dir"');
    const idxDetect = bgSource.indexOf('detect_pending_migrations "$target_release_dir"');
    assert.ok(idxChown > 0 && idxChmod > idxChown && idxDetect > idxChmod);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test("operating-ledger-owner-psql.sh isolates pgpass & env in a 0700 mktemp -d directory without leaking DATABASE_OWNER_URL", async () => {
  const src = await readFile(OWNER_PSQL_SCRIPT, "utf8");
  assert.match(src, /^umask 077$/mu);
  assert.match(src, /mktemp -d/u);
  assert.match(src, /flag:\s*"wx"/u);

  const workDir = await createTempDir("jg-owner-psql-test-");
  try {
    const fakeBin = join(workDir, "bin");
    const tmpRoot = join(workDir, "tmp");
    const captureFile = join(workDir, "psql-env.json");
    await mkdir(fakeBin, { recursive: true });
    await mkdir(tmpRoot, { recursive: true });

    const fakePsql = join(fakeBin, "psql");
    await writeFile(
      fakePsql,
      `#!/usr/bin/env node
const fs = require("node:fs");
const path = require("node:path");
const pgpass = process.env.PGPASSFILE;
const dirStat = fs.statSync(path.dirname(pgpass));
const fileStat = fs.statSync(pgpass);
fs.writeFileSync(${JSON.stringify(captureFile)}, JSON.stringify({
  argv: process.argv.slice(2),
  hasOwnerUrl: Boolean(process.env.DATABASE_OWNER_URL),
  pgHost: process.env.PGHOST,
  pgPort: process.env.PGPORT,
  pgUser: process.env.PGUSER,
  pgDatabase: process.env.PGDATABASE,
  pgpassDir: path.dirname(pgpass),
  dirMode: dirStat.mode & 0o777,
  fileMode: fileStat.mode & 0o777,
  pgpassContent: fs.readFileSync(pgpass, "utf8")
}));
`
    );
    await chmod(fakePsql, 0o755);

    const res = spawnSync("bash", [OWNER_PSQL_SCRIPT, "-c", "SELECT 1;"], {
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
        TMPDIR: tmpRoot,
        DATABASE_OWNER_URL: "postgresql://pg_owner:s3cr%3Aet@127.0.0.1:5432/jiangkong_test?sslmode=disable"
      }
    });
    assert.equal(res.status, 0, res.stderr);
    const observed = JSON.parse(await readFile(captureFile, "utf8"));
    assert.equal(observed.hasOwnerUrl, false);
    assert.equal(observed.pgHost, "127.0.0.1");
    assert.equal(observed.pgPort, "5432");
    assert.equal(observed.pgUser, "pg_owner");
    assert.equal(observed.pgDatabase, "jiangkong_test");
    assert.equal(observed.dirMode, 0o700);
    assert.equal(observed.fileMode, 0o600);
    assert.match(observed.pgpassContent, /s3cr\\:et/u);
    assert.equal(await exists(observed.pgpassDir), false, "0700 temp dir must be cleaned up on exit");
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
