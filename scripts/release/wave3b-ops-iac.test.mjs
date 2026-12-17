import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createCosAuthorization,
  downloadWalSegment,
  uploadWalSegment,
  validateWalCosConfig
} from "../../deploy/postgresql/wal-archive/cos-wal-transfer.mjs";
import {
  packageReleaseBundle,
  shouldExcludeApiDistFile,
  shouldExcludeApiScriptFile,
  stageBundledPrismaCli
} from "./package-release-bundle.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const DEPLOY_DIR = join(REPO_ROOT, "deploy");
const BLUE_GREEN_DEPLOY = join(DEPLOY_DIR, "blue-green", "deploy-blue-green.sh");
const BLUE_GREEN_ROLLBACK = join(DEPLOY_DIR, "blue-green", "rollback-blue-green.sh");
const WAL_ARCHIVE_SH = join(DEPLOY_DIR, "postgresql", "wal-archive", "archive-wal-to-cos.sh");
const WAL_RESTORE_SH = join(DEPLOY_DIR, "postgresql", "wal-archive", "restore-wal-from-cos.sh");
const PITR_DRILL_SH = join(DEPLOY_DIR, "postgresql", "wal-archive", "pitr-restore-drill.sh");
const BUNDLER_MJS = join(REPO_ROOT, "scripts", "release", "package-release-bundle.mjs");

function sha256(content) {
  return createHash("sha256").update(content).digest("hex");
}

function findFilesByExt(rootDir, ext) {
  const results = [];
  function walk(current) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const fullPath = join(current, entry.name);
      if (entry.isDirectory()) walk(fullPath);
      else if (entry.isFile() && entry.name.endsWith(ext)) results.push(fullPath);
    }
  }
  walk(rootDir);
  return results.sort();
}

function createSyntheticBundle(
  workDir,
  releaseId,
  { tamperSha256 = false, platform = process.platform, arch = process.arch } = {}
) {
  const srcRoot = join(workDir, `bundle-src-${releaseId}`);
  const relRoot = join(srcRoot, "release");
  mkdirSync(join(relRoot, "api", "dist"), { recursive: true });
  mkdirSync(join(relRoot, "api", "prisma", "migrations", "20260101000000_init"), {
    recursive: true
  });
  mkdirSync(join(relRoot, "web-admin", "dist", "assets"), { recursive: true });

  writeFileSync(join(relRoot, "api", "dist", "main.js"), `console.log("${releaseId}");\n`);
  writeFileSync(
    join(relRoot, "api", "prisma", "schema.prisma"),
    'datasource db { provider = "postgresql" }\n'
  );
  writeFileSync(
    join(relRoot, "api", "prisma", "migrations", "20260101000000_init", "migration.sql"),
    "-- synthetic\n"
  );
  writeFileSync(join(relRoot, "web-admin", "dist", "index.html"), `<html>${releaseId}</html>\n`);
  writeFileSync(join(relRoot, "web-admin", "dist", "assets", "app.js"), "console.log(1);\n");
  writeFileSync(join(relRoot, "web-admin", "dist", "assets", "app.js.gz"), "fake-gz");

  const manifest = {
    schemaVersion: 1,
    releaseId,
    gitSha: "0123456789abcdef0123456789abcdef01234567",
    platform,
    arch,
    migrationCount: 383
  };
  writeFileSync(join(relRoot, "release-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);

  const relFiles = [
    "api/dist/main.js",
    "api/prisma/migrations/20260101000000_init/migration.sql",
    "api/prisma/schema.prisma",
    "release-manifest.json",
    "web-admin/dist/assets/app.js",
    "web-admin/dist/assets/app.js.gz",
    "web-admin/dist/index.html"
  ];
  const sums = relFiles
    .map((relPath) => {
      const digest = sha256(readFileSync(join(relRoot, relPath)));
      const effectiveDigest =
        tamperSha256 && relPath === "api/dist/main.js" ? "0".repeat(64) : digest;
      return `${effectiveDigest}  ./${relPath}`;
    })
    .join("\n");
  writeFileSync(join(relRoot, "SHA256SUMS"), `${sums}\n`);

  const bundlePath = join(workDir, `jiangkong-release-${releaseId}.tar.gz`);
  const tarRes = spawnSync("tar", ["-czf", bundlePath, "-C", srcRoot, "release"], {
    encoding: "utf8"
  });
  assert.equal(tarRes.status, 0, tarRes.stderr);
  const bundleDigest = sha256(readFileSync(bundlePath));
  writeFileSync(`${bundlePath}.sha256`, `${bundleDigest}  jiangkong-release-${releaseId}.tar.gz\n`);
  return bundlePath;
}

function setupBlueGreenSandbox(
  workDir,
  {
    includeJxc = true,
    nginxTestFail = false,
    nginxReloadFailCall = 0,
    readinessCode = "200"
  } = {}
) {
  const baseDir = join(workDir, "srv-jiangkong");
  const releasesDir = join(baseDir, "releases");
  const slotsDir = join(baseDir, "slots");
  const stateDir = join(baseDir, "state");
  const slotEnvDir = join(workDir, "etc-jiangkong");
  const nginxDir = join(workDir, "etc-nginx");
  const fakeBin = join(workDir, "fake-bin");
  const cmdLog = join(workDir, "commands.log");
  const reloadCounter = join(workDir, "reload.count");

  mkdirSync(releasesDir, { recursive: true });
  mkdirSync(slotsDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(slotEnvDir, { recursive: true });
  mkdirSync(nginxDir, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(cmdLog, "");
  writeFileSync(reloadCounter, "0");

  const prevRelease = join(releasesDir, "20261209T000000Z-prev00000000");
  mkdirSync(join(prevRelease, "api", "dist"), { recursive: true });
  mkdirSync(join(prevRelease, "web-admin", "dist"), { recursive: true });
  writeFileSync(join(prevRelease, "api", "dist", "main.js"), "console.log('prev');\n");
  writeFileSync(join(prevRelease, "web-admin", "dist", "index.html"), "<html>prev</html>\n");
  writeFileSync(
    join(prevRelease, "release-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      releaseId: "20261209T000000Z-prev00000000",
      gitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      migrationCount: 383
    })
  );
  symlinkSync(prevRelease, join(slotsDir, "3000"));
  symlinkSync(join(prevRelease, "web-admin"), join(baseDir, "current-web"));
  writeFileSync(
    join(stateDir, "current-release.json"),
    JSON.stringify({
      schemaVersion: 1,
      releaseId: "20261209T000000Z-prev00000000",
      gitSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      migrationCount: 383,
      migrationsApplied: false,
      activeSlot: 3000,
      releaseDir: prevRelease
    })
  );

  const upstreamConf = join(nginxDir, "jiangkong-upstream-active.conf");
  writeFileSync(
    upstreamConf,
    "upstream jiangkong_api_active {\n    server 127.0.0.1:3000;\n    keepalive 16;\n    keepalive_timeout 3s;\n}\n"
  );

  const siteConf = join(nginxDir, "jiangkong-site.conf");
  writeFileSync(
    siteConf,
    includeJxc
      ? [
          "upstream jxc_erp_upstream { server 127.0.0.1:18732; keepalive 8; }",
          "server {",
          "  location = /jxc/api/v1/sso/callback { proxy_pass http://jxc_erp_upstream/jxc/api/v1/sso/callback; }",
          "  location ^~ /jxc/ { proxy_pass http://jxc_erp_upstream; }",
          "  location ^~ /api/ { proxy_pass http://jiangkong_api_active/; }",
          "}"
        ].join("\n")
      : "server { location ^~ /api/ { proxy_pass http://jiangkong_api_active/; } }\n"
  );

  const systemctlMock = join(fakeBin, "systemctl");
  writeFileSync(
    systemctlMock,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'slot_env_val=""',
      'if [[ "${1:-}" == "reload" && "${2:-}" == "nginx" ]]; then',
      '  n=$(( $(cat "${MOCK_RELOAD_COUNTER}") + 1 ))',
      '  printf "%s" "$n" > "${MOCK_RELOAD_COUNTER}"',
      '  printf "systemctl reload nginx (call=%s)\\n" "$n" >> "${MOCK_CMD_LOG}"',
      '  if [[ "${MOCK_NGINX_RELOAD_FAIL_CALL:-0}" == "$n" ]]; then echo "simulated nginx reload fail" >&2; exit 1; fi',
      "  exit 0",
      "fi",
      'if [[ "${2:-}" == jiangkong-api@*.service ]]; then',
      '  port="${2#jiangkong-api@}"; port="${port%.service}"',
      '  if [[ -f "${SLOT_ENV_DIR}/slot-${port}.env" ]]; then',
      '    p_val="$(grep "^PORT=" "${SLOT_ENV_DIR}/slot-${port}.env" | tail -n 1 || true)"',
      '    w_val="$(grep "^BACKGROUND_WORKERS_ENABLED=" "${SLOT_ENV_DIR}/slot-${port}.env" | tail -n 1 || true)"',
      '    slot_env_val="${p_val} ${w_val}"',
      "  fi",
      "fi",
      'printf "systemctl %s %s %s\\n" "${1:-}" "${2:-}" "$slot_env_val" >> "${MOCK_CMD_LOG}"'
    ].join("\n")
  );
  chmodSync(systemctlMock, 0o755);

  const nginxMock = join(fakeBin, "nginx");
  writeFileSync(
    nginxMock,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'printf "nginx %s\\n" "$*" >> "${MOCK_CMD_LOG}"',
      'if [[ "${1:-}" == "-t" && "${MOCK_NGINX_TEST_FAIL:-false}" == "true" ]]; then',
      '  echo "nginx: configuration file test failed" >&2',
      "  exit 1",
      "fi",
      'if [[ "${1:-}" == "-s" && "${2:-}" == "reload" ]]; then',
      '  n=$(( $(cat "${MOCK_RELOAD_COUNTER}") + 1 ))',
      '  printf "%s" "$n" > "${MOCK_RELOAD_COUNTER}"',
      '  if [[ "${MOCK_NGINX_RELOAD_FAIL_CALL:-0}" == "$n" ]]; then echo "simulated nginx reload fail" >&2; exit 1; fi',
      "fi"
    ].join("\n")
  );
  chmodSync(nginxMock, 0o755);

  const curlMock = join(fakeBin, "curl");
  writeFileSync(
    curlMock,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'url="${@: -1}"',
      'printf "curl %s\\n" "$url" >> "${MOCK_CMD_LOG}"',
      'printf "%s" "${MOCK_READINESS_CODE:-200}"'
    ].join("\n")
  );
  chmodSync(curlMock, 0o755);

  return {
    baseDir,
    releasesDir,
    slotsDir,
    stateDir,
    slotEnvDir,
    upstreamConf,
    siteConf,
    prevRelease,
    cmdLog,
    env: {
      ...process.env,
      PATH: `${fakeBin}:${process.env.PATH}`,
      JIANGKONG_BASE_DIR: baseDir,
      RELEASES_DIR: releasesDir,
      SLOTS_DIR: slotsDir,
      STATE_DIR: stateDir,
      CURRENT_WEB_LINK: join(baseDir, "current-web"),
      SLOT_ENV_DIR: slotEnvDir,
      NGINX_UPSTREAM_CONF: upstreamConf,
      NGINX_SITE_CONF: siteConf,
      MIN_FREE_DISK_MIB: "1",
      READINESS_TIMEOUT_SEC: "2",
      READINESS_INTERVAL_SEC: "1",
      USE_SUDO: "false",
      MOCK_CMD_LOG: cmdLog,
      MOCK_RELOAD_COUNTER: reloadCounter,
      MOCK_NGINX_TEST_FAIL: nginxTestFail ? "true" : "false",
      MOCK_NGINX_RELOAD_FAIL_CALL: String(nginxReloadFailCall),
      MOCK_READINESS_CODE: readinessCode
    }
  };
}

test("bash -n passes on every .sh script in deploy/", () => {
  const shellScripts = findFilesByExt(DEPLOY_DIR, ".sh");
  assert.ok(
    shellScripts.length >= 5,
    `expected at least 5 shell scripts under deploy/, found ${shellScripts.length}`
  );
  for (const scriptPath of shellScripts) {
    const res = spawnSync("bash", ["-n", scriptPath], { encoding: "utf8" });
    assert.equal(res.status, 0, `bash -n failed for ${scriptPath}: ${res.stderr}`);
  }
});

test(".github/workflows/build-release-bundle.yml is valid YAML and runs extracted-bundle require smoke test", () => {
  const workflowPath = join(REPO_ROOT, ".github", "workflows", "build-release-bundle.yml");
  const content = readFileSync(workflowPath, "utf8");

  const rubyProbe = spawnSync("ruby", ["-ryaml", "-e", "YAML.load_file(ARGV[0])", workflowPath], {
    encoding: "utf8"
  });
  if (!rubyProbe.error) {
    assert.equal(rubyProbe.status, 0, `YAML parse error: ${rubyProbe.stderr}`);
  }

  assert.match(content, /^name:\s*Build Release Bundle$/mu);
  assert.match(content, /^\s*workflow_dispatch:/mu);
  assert.match(content, /^\s*tags:\n\s*-\s*"v\*"/mu);
  assert.match(content, /^permissions:\n\s*contents:\s*read$/mu);
  assert.match(content, /node-version:\s*22/u);
  assert.doesNotMatch(content, /node-version:\s*20\b/u);
  assert.match(content, /version:\s*9\.15\.9/u);
  assert.match(content, /actions\/checkout@[0-9a-f]{40}/u);
  assert.match(content, /pnpm\/action-setup@[0-9a-f]{40}/u);
  assert.match(content, /actions\/setup-node@[0-9a-f]{40}/u);
  assert.match(content, /actions\/upload-artifact@[0-9a-f]{40}/u);
  assert.match(content, /node scripts\/release\/package-release-bundle\.mjs/u);
  assert.match(content, /sha256sum -c SHA256SUMS/u);
  assert.match(content, /manifest\.platform !== "linux" \|\| manifest\.arch !== "x64"/u);
  assert.match(content, /!manifest\.api\?\.hasPrismaCli/u);
  assert.match(content, /CHECKPOINT_DISABLE=1 \.\/api\/node_modules\/\.bin\/prisma --version/u);
  assert.match(content, /require\("\.\/api\/node_modules\/sharp"\)/u);
  assert.match(content, /require\("\.\/api\/node_modules\/@prisma\/client"\)/u);
  assert.match(content, /require\("\.\/api\/dist\/contract-document\/contract-body-pdf-converter\.js"\)/u);
  assert.match(content, /require\("\.\/api\/dist\/app\.module\.js"\)/u);
});

test("production IaC templates, scripts, and runbook satisfy all Wave 3B safety contracts", () => {
  const siteConf = readFileSync(join(DEPLOY_DIR, "nginx", "jiangkong-site.conf.example"), "utf8");
  assert.match(siteConf, /upstream\s+jxc_erp_upstream/u);
  assert.match(siteConf, /127\.0\.0\.1:18732/u);
  assert.match(siteConf, /proxy_pass\s+http:\/\/jxc_erp_upstream;/u);
  assert.match(siteConf, /location\s+\^~\s+\/jxc\//u);
  assert.match(
    siteConf,
    /location\s+\^~\s+\/jxc\/\s*\{[\s\S]*?location\s+~\*\s+\^\/jxc\/api\/v1\/sso\/callback\/\?\$\s*\{[\s\S]*?proxy_pass\s+http:\/\/jxc_erp_upstream;/u
  );
  assert.doesNotMatch(siteConf, /location\s+=\s+\/(?:jxc\/api|api)\//u);
  assert.match(siteConf, /location\s+~\*\s+\^\/api\/health\/readiness\/\?\$/u);
  assert.doesNotMatch(
    siteConf,
    /health\/readiness[\s\S]{0,300}?(?:allow\s+127\.0\.0\.1|deny\s+all)/u,
    "/api/health/readiness must stay publicly reachable with gentle rate limiting"
  );
  assert.match(siteConf, /ssl_protocols\s+TLSv1\.2\s+TLSv1\.3;/u);
  assert.match(siteConf, /gzip\s+on;/u);
  assert.match(siteConf, /gzip_static\s+on;/u);
  assert.match(siteConf, /immutable/u);
  assert.doesNotMatch(
    siteConf,
    /add_header\s+Cache-Control\s+"[^"]*immutable[^"]*"\s+always;/u,
    "/assets/ immutable Cache-Control must not use `always` (never cache 404/429/5xx error responses)"
  );
  assert.doesNotMatch(
    siteConf,
    /^ {4}limit_conn\s+jgzg_conn\s+(?:[1-9]|[1-9]\d)\s*;/mu,
    "server-level limit_conn must stay >= 100 so office HTTP/2 asset bursts are never rejected"
  );
  assert.doesNotMatch(siteConf, /^\s*expires\s+1y;/mu);
  assert.match(siteConf, /Strict-Transport-Security/u);
  assert.match(siteConf, /X-Content-Type-Options/u);
  assert.match(siteConf, /X-Frame-Options/u);
  assert.match(siteConf, /Referrer-Policy/u);
  assert.match(siteConf, /Permissions-Policy/u);
  assert.match(siteConf, /Content-Security-Policy-Report-Only/u);
  assert.doesNotMatch(siteConf, /^\s*add_header\s+Content-Security-Policy\s+"/mu);
  assert.match(siteConf, /location\s+=\s+\/robots\.txt/u);
  assert.match(siteConf, /Disallow:\s*\//u);

  const upstreamConf = readFileSync(
    join(DEPLOY_DIR, "nginx", "jiangkong-upstream-active.conf.example"),
    "utf8"
  );
  assert.match(upstreamConf, /upstream\s+jiangkong_api_active/u);
  assert.match(upstreamConf, /127\.0\.0\.1:3000/u);
  assert.match(upstreamConf, /keepalive\s+16;/u);
  assert.match(upstreamConf, /keepalive_timeout\s+3s;/u);

  const systemdUnit = readFileSync(
    join(DEPLOY_DIR, "systemd", "jiangkong-api@.service.example"),
    "utf8"
  );
  assert.match(systemdUnit, /^Environment=PORT=%i$/mu);
  assert.match(systemdUnit, /^Environment=NODE_OPTIONS=--max-old-space-size=768$/mu);
  assert.match(systemdUnit, /^Environment=UV_THREADPOOL_SIZE=8$/mu);
  assert.match(systemdUnit, /^MemoryHigh=1800M$/mu);
  assert.match(systemdUnit, /^MemoryMax=2200M$/mu);
  assert.match(systemdUnit, /^TimeoutStopSec=45$/mu);
  assert.match(systemdUnit, /^KillSignal=SIGTERM$/mu);
  assert.match(systemdUnit, /^StartLimitBurst=5$/mu);
  assert.match(systemdUnit, /^OOMScoreAdjust=200$/mu);
  assert.match(systemdUnit, /^EnvironmentFile=\/etc\/jiangkong\/api\.env$/mu);
  assert.match(systemdUnit, /^EnvironmentFile=-\/etc\/jiangkong\/slot-%i\.env$/mu);
  assert.match(systemdUnit, /^ReadWritePaths=-\/var\/log\/jiangkong -\/var\/lib\/jiangkong$/mu);
  assert.match(systemdUnit, /PORT=3001/u);

  const walConf = readFileSync(
    join(DEPLOY_DIR, "postgresql", "wal-archive", "98-jiangkong-wal-archive.conf.example"),
    "utf8"
  );
  assert.match(walConf, /^wal_level\s*=\s*replica$/mu);
  assert.match(walConf, /^archive_mode\s*=\s*on$/mu);
  assert.match(walConf, /^archive_library\s*=\s*''$/mu);
  assert.match(walConf, /^archive_timeout\s*=\s*300$/mu);
  assert.match(
    walConf,
    /^archive_command\s*=\s*'\/usr\/local\/bin\/jiangkong-archive-wal\.sh "%p" "%f"'$/mu
  );

  const pgTuningConf = readFileSync(
    join(DEPLOY_DIR, "postgresql", "99-jiangkong-tuning.conf.example"),
    "utf8"
  );
  assert.match(pgTuningConf, /^log_parameter_max_length\s*=\s*0$/mu);
  assert.match(pgTuningConf, /^log_parameter_max_length_on_error\s*=\s*0$/mu);

  // Verify PITR drill cleans anonymous volumes and isolates containers
  const pitrScript = readFileSync(PITR_DRILL_SH, "utf8");
  assert.match(pitrScript, /docker rm --force --volumes/u);
  assert.match(pitrScript, /--network none/u);
  assert.match(pitrScript, /trap cleanup EXIT INT TERM/u);

  // Verify deploy-blue-green.sh never passes DB URL in argv and preserves exact grant order
  const bgDeployScript = readFileSync(BLUE_GREEN_DEPLOY, "utf8");
  assert.match(bgDeployScript, /PGSERVICEFILE=/u);
  assert.doesNotMatch(bgDeployScript, /psql "\$db_url"/u);
  assert.doesNotMatch(bgDeployScript, /pg_dump .* "\$db_url"/u);
  const idxFence = bgDeployScript.indexOf("grant-project-participating-company-fence-runtime-role.sh");
  const idxLedgerV2 = bgDeployScript.indexOf("operating-ledger-v2-runtime-grants.sql");
  assert.ok(idxFence > 0 && idxLedgerV2 > idxFence, "fence grant must execute before operating-ledger-v2 grants");

  // Verify runbook points to /api/health (not SPA /health) and clarifies linux/x64 builds
  const runbook = readFileSync(join(REPO_ROOT, "docs", "runbooks", "blue-green-and-pitr.md"), "utf8");
  assert.match(runbook, /https:\/\/jgzg\.site\/api\/health/u);
  assert.doesNotMatch(runbook, /https:\/\/jgzg\.site\/health`/u);
  assert.match(runbook, /PORT=3001/u);
  assert.match(runbook, /linux\/x64/u);
});

test("package-release-bundle.mjs bundles runtime prisma task12-*.cjs, fails closed on missing prisma require, and strips .d.ts", async () => {
  const dryRun = spawnSync(process.execPath, [BUNDLER_MJS, "--dry-run", "--skip-build"], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const summary = JSON.parse(dryRun.stdout);
  assert.equal(summary.dryRun, true);
  assert.equal(summary.platform, process.platform);
  assert.equal(summary.arch, process.arch);
  assert.match(summary.gitSha, /^[0-9a-f]{40}$/u);
  assert.ok(summary.migrationCount >= 380);

  assert.equal(shouldExcludeApiDistFile("app.module.d.ts"), true);
  assert.equal(shouldExcludeApiDistFile("nested/foo.d.ts.map"), true);
  assert.equal(shouldExcludeApiDistFile("tsconfig.tsbuildinfo"), true);
  assert.equal(shouldExcludeApiDistFile("main.js"), false);
  assert.equal(shouldExcludeApiScriptFile("create-trial-users.cjs"), true);
  assert.equal(shouldExcludeApiScriptFile("execute-test-business-zeroing.cjs"), true);
  assert.equal(shouldExcludeApiScriptFile("seed-demo-data.cjs"), true);
  assert.equal(shouldExcludeApiScriptFile("operational-write-freeze-policy.cjs"), false);
  assert.equal(shouldExcludeApiScriptFile("execute-contract-draft-retention.cjs"), false);

  const tempRepo = mkdtempSync(join(tmpdir(), "jiangkong-bundler-test-"));
  try {
    spawnSync("git", ["init"], { cwd: tempRepo, encoding: "utf8" });
    spawnSync("git", ["config", "user.email", "ci@example.com"], { cwd: tempRepo });
    spawnSync("git", ["config", "user.name", "CI"], { cwd: tempRepo });

    mkdirSync(join(tempRepo, "packages", "shared-domain", "dist", "esm"), { recursive: true });
    writeFileSync(join(tempRepo, "packages", "shared-domain", "package.json"), '{"name":"@jiangkong/shared-domain"}\n');
    writeFileSync(join(tempRepo, "packages", "shared-domain", "dist", "index.js"), "module.exports = {};\n");
    writeFileSync(join(tempRepo, "packages", "shared-domain", "dist", "index.d.ts"), "export {};\n");
    writeFileSync(join(tempRepo, "packages", "shared-domain", "dist", "esm", "index.js"), "export default {};\n");

    mkdirSync(join(tempRepo, "services", "api", "dist", "contract-document"), { recursive: true });
    mkdirSync(join(tempRepo, "services", "api", "prisma", "migrations", "20261210000000_test"), {
      recursive: true
    });
    writeFileSync(join(tempRepo, "services", "api", "package.json"), '{"name":"@jiangkong/api"}\n');
    writeFileSync(join(tempRepo, "services", "api", "dist", "main.js"), "console.log('ok');\n");
    writeFileSync(
      join(tempRepo, "services", "api", "dist", "contract-document", "converter.js"),
      'const c = require("../../prisma/task12-official-document-child.cjs"); module.exports = c;\n'
    );
    writeFileSync(join(tempRepo, "services", "api", "dist", "main.d.ts"), "export {};\n");
    writeFileSync(join(tempRepo, "services", "api", "dist", "tsconfig.tsbuildinfo"), "{}\n");
    writeFileSync(join(tempRepo, "services", "api", "prisma", "schema.prisma"), "datasource db {}\n");
    writeFileSync(
      join(tempRepo, "services", "api", "prisma", "migrations", "20261210000000_test", "migration.sql"),
      "SELECT 1;\n"
    );
    for (const cjs of [
      "task12-document-context.cjs",
      "task12-official-document-child.cjs",
      "task12-official-document-fidelity.cjs",
      "task12-official-document-profile.cjs",
      "task12-official-document-profiles.cjs",
      "task12-official-document-registry.cjs"
    ]) {
      writeFileSync(join(tempRepo, "services", "api", "prisma", cjs), "module.exports = { ok: true };\n");
    }

    mkdirSync(join(tempRepo, "services", "api", "scripts"), { recursive: true });
    writeFileSync(
      join(tempRepo, "services", "api", "scripts", "create-trial-users.cjs"),
      "module.exports = {};\n"
    );
    writeFileSync(
      join(tempRepo, "services", "api", "scripts", "operational-write-freeze-policy.cjs"),
      "module.exports = {};\n"
    );

    mkdirSync(join(tempRepo, "apps", "web-admin", "dist", "assets"), { recursive: true });
    writeFileSync(join(tempRepo, "apps", "web-admin", "dist", "index.html"), "<html></html>\n");
    writeFileSync(join(tempRepo, "apps", "web-admin", "dist", "assets", "a.js"), "1;\n");
    writeFileSync(join(tempRepo, "apps", "web-admin", "dist", "assets", "a.js.gz"), "gz");
    writeFileSync(join(tempRepo, "apps", "web-admin", "dist", "assets", "a.js.br"), "br");

    mkdirSync(join(tempRepo, "deploy", "blue-green"), { recursive: true });
    writeFileSync(join(tempRepo, "deploy", "blue-green", "deploy-blue-green.sh"), "#!/usr/bin/env bash\n");

    spawnSync("git", ["add", "."], { cwd: tempRepo });
    spawnSync("git", ["commit", "-m", "synthetic"], { cwd: tempRepo });

    const outDir = join(tempRepo, "out");
    const result = await packageReleaseBundle({
      dryRun: false,
      skipBuild: true,
      skipProdDeps: true,
      allowDirty: false,
      outDir,
      releaseId: "20261210T000000Z-test01",
      repoRoot: tempRepo,
      help: false
    });

    assert.equal(result.manifest.platform, process.platform);
    assert.equal(result.manifest.arch, process.arch);
    assert.equal(result.manifest.api.strippedDtsCount, 1);

    const extractDir = join(tempRepo, "extracted");
    mkdirSync(extractDir, { recursive: true });
    const untar = spawnSync("tar", ["-xzf", result.bundlePath, "-C", extractDir], {
      encoding: "utf8"
    });
    assert.equal(untar.status, 0, untar.stderr);
    assert.equal(
      existsSync(join(extractDir, "release", "api", "prisma", "task12-official-document-child.cjs")),
      true
    );
    assert.equal(
      existsSync(join(extractDir, "release", "api", "prisma", "task12-official-document-profile.cjs")),
      true
    );
    assert.equal(existsSync(join(extractDir, "release", "api", "dist", "main.d.ts")), false);
    assert.equal(
      existsSync(join(extractDir, "release", "api", "scripts", "create-trial-users.cjs")),
      false
    );
    assert.equal(
      existsSync(join(extractDir, "release", "api", "scripts", "operational-write-freeze-policy.cjs")),
      true
    );

    // Fail-closed check when dist references an unbundled prisma/*.cjs file
    writeFileSync(
      join(tempRepo, "services", "api", "dist", "contract-document", "bad.js"),
      'require("../../prisma/unbundled-missing.cjs");\n'
    );
    await assert.rejects(
      packageReleaseBundle({
        dryRun: false,
        skipBuild: true,
        skipProdDeps: true,
        allowDirty: true,
        outDir,
        releaseId: "20261210T000001Z-test02",
        repoRoot: tempRepo,
        help: false
      }),
      /unbundled-missing\.cjs/u
    );
  } finally {
    rmSync(tempRepo, { recursive: true, force: true });
  }
});

test("deploy-blue-green.sh & rollback-blue-green.sh enforce PORT=%i slot env, OS/arch check, atomic reverts on reload failure, and zero-overlap handoff", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-bg-test-"));
  try {
    const bundlePath = createSyntheticBundle(workDir, "20261210T120000Z-new111111111");
    const wrongArchBundle = createSyntheticBundle(workDir, "20261210T120009Z-wrongarch", {
      platform: "darwin",
      arch: "arm64"
    });
    const tamperedBundle = createSyntheticBundle(workDir, "20261210T120001Z-bad222222222", {
      tamperSha256: true
    });

    // 1. Dry-run succeeds cleanly
    const drySandbox = setupBlueGreenSandbox(join(workDir, "case-dry"));
    const dryRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", bundlePath], {
      env: drySandbox.env,
      encoding: "utf8"
    });
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.match(dryRes.stdout, /DRY-RUN 预演通过/u);
    assert.match(dryRes.stdout, /PORT=3001/u);
    assert.equal(readFileSync(drySandbox.cmdLog, "utf8"), "");

    // 2. Rejects cross-platform/arch bundle
    const archMismatchRes = spawnSync(
      "bash",
      [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", wrongArchBundle],
      {
        env: { ...drySandbox.env, HOST_PLATFORM_OVERRIDE: "linux", HOST_ARCH_OVERRIDE: "x64" },
        encoding: "utf8"
      }
    );
    assert.notEqual(archMismatchRes.status, 0);
    assert.match(archMismatchRes.stderr, /不匹配/u);

    // 3. Rejects missing jxc-erp & tampered SHA256SUMS
    const noJxcSandbox = setupBlueGreenSandbox(join(workDir, "case-nojxc"), { includeJxc: false });
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", bundlePath], {
        env: noJxcSandbox.env,
        encoding: "utf8"
      }).status,
      0
    );
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", tamperedBundle], {
        env: drySandbox.env,
        encoding: "utf8"
      }).status,
      0
    );

    // 4. Standby readiness 503 leaves live slot & standby symlink untouched
    const unhealthySandbox = setupBlueGreenSandbox(join(workDir, "case-unhealthy"), {
      readinessCode: "503"
    });
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
        env: unhealthySandbox.env,
        encoding: "utf8"
      }).status,
      0
    );
    assert.match(readFileSync(unhealthySandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3000/u);
    assert.equal(existsSync(join(unhealthySandbox.slotsDir, "3001")), false);

    // 5. Phase B nginx reload failure atomically reverts upstream, current-web, AND standby symlink
    const reloadFail1Sandbox = setupBlueGreenSandbox(join(workDir, "case-reload-fail-1"), {
      nginxReloadFailCall: 1
    });
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
        env: reloadFail1Sandbox.env,
        encoding: "utf8"
      }).status,
      0
    );
    assert.match(readFileSync(reloadFail1Sandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3000/u);
    assert.equal(
      readlinkSync(join(reloadFail1Sandbox.baseDir, "current-web")),
      join(reloadFail1Sandbox.prevRelease, "web-admin")
    );
    assert.equal(existsSync(join(reloadFail1Sandbox.slotsDir, "3001")), false);

    // 6. Phase D nginx reload failure restores upstream to standby 3001 AND records activeSlot: 3001
    const reloadFail2Sandbox = setupBlueGreenSandbox(join(workDir, "case-reload-fail-2"), {
      nginxReloadFailCall: 2
    });
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
        env: reloadFail2Sandbox.env,
        encoding: "utf8"
      }).status,
      0
    );
    assert.match(readFileSync(reloadFail2Sandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3001/u);
    const phaseDFallbackState = JSON.parse(
      readFileSync(join(reloadFail2Sandbox.stateDir, "current-release.json"), "utf8")
    );
    assert.equal(phaseDFallbackState.activeSlot, 3001);

    // 7. Full mocked 0ms cutover + zero-overlap worker handoff with explicit PORT=3001 / PORT=3000
    const liveSandbox = setupBlueGreenSandbox(join(workDir, "case-live"));
    const liveRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.equal(liveRes.status, 0, `${liveRes.stdout}\n${liveRes.stderr}`);

    assert.match(readFileSync(join(liveSandbox.slotEnvDir, "slot-3001.env"), "utf8"), /^PORT=3001$/mu);
    assert.match(readFileSync(join(liveSandbox.slotEnvDir, "slot-3000.env"), "utf8"), /^PORT=3000$/mu);

    const cmdLines = readFileSync(liveSandbox.cmdLog, "utf8").trim().split("\n");
    const idxStart3001 = cmdLines.findIndex((line) =>
      line.includes("systemctl start jiangkong-api@3001.service PORT=3001 BACKGROUND_WORKERS_ENABLED=false")
    );
    const idxStop3000 = cmdLines.findIndex((line) =>
      line.includes("systemctl stop jiangkong-api@3000.service")
    );
    const idxStart3000 = cmdLines.findIndex((line) =>
      line.includes("systemctl start jiangkong-api@3000.service PORT=3000 BACKGROUND_WORKERS_ENABLED=true")
    );
    const idxStop3001 = cmdLines.findIndex((line) =>
      line.includes("systemctl stop jiangkong-api@3001.service")
    );
    assert.ok(idxStart3001 >= 0, `missing standby start with PORT=3001 & workers=false:\n${cmdLines.join("\n")}`);
    assert.ok(idxStop3000 > idxStart3001);
    assert.ok(idxStart3000 > idxStop3000);
    assert.ok(idxStop3001 > idxStart3000);

    // 8. Rollback rejects ambiguous upstream mentioning BOTH 3000 & 3001
    const savedUpstream = readFileSync(liveSandbox.upstreamConf, "utf8");
    writeFileSync(
      liveSandbox.upstreamConf,
      "upstream jiangkong_api_active {\n  server 127.0.0.1:3000;\n  server 127.0.0.1:3001;\n}\n"
    );
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_ROLLBACK, "--dry-run"], {
        env: liveSandbox.env,
        encoding: "utf8"
      }).status,
      0
    );
    writeFileSync(liveSandbox.upstreamConf, savedUpstream);

    // 9. Rollback migration boundary guard + live rollback with PORT=%i
    const finalState = JSON.parse(
      readFileSync(join(liveSandbox.stateDir, "current-release.json"), "utf8")
    );
    writeFileSync(
      join(liveSandbox.stateDir, "current-release.json"),
      JSON.stringify({ ...finalState, migrationsApplied: true })
    );
    assert.notEqual(
      spawnSync("bash", [BLUE_GREEN_ROLLBACK], { env: liveSandbox.env, encoding: "utf8" }).status,
      0
    );
    const rbLive = spawnSync("bash", [BLUE_GREEN_ROLLBACK, "--allow-post-migration-rollback"], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.equal(rbLive.status, 0, `${rbLive.stdout}\n${rbLive.stderr}`);
    assert.equal(
      readlinkSync(join(liveSandbox.baseDir, "current-web")),
      join(liveSandbox.prevRelease, "web-admin")
    );
  } finally {
    spawnSync("chmod", ["-R", "u+w", workDir]);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("archive-wal-to-cos.sh & restore-wal-from-cos.sh parse wal-archive.env routing keys safely and enforce fail-closed WAL/PITR contracts", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-wal-test-"));
  try {
    const segName = "000000010000000000000042";
    const walFile = join(workDir, segName);
    const walBytes = Buffer.from("synthetic-pg16-wal-segment-payload-for-test");
    writeFileSync(walFile, walBytes);
    const expectedDigest = sha256(walBytes);

    // 1. Parse WAL_ARCHIVE_PREFIX, WAL_ARCHIVE_HOST_TAG, WAL_ARCHIVE_TIMEOUT_SEC from 0600 env file
    const walEnvFile = join(workDir, "wal-archive.env");
    writeFileSync(
      walEnvFile,
      [
        "WAL_ARCHIVE_PREFIX=wal/pg16-custom",
        "WAL_ARCHIVE_HOST_TAG=jgzg-prod-primary",
        "WAL_ARCHIVE_TIMEOUT_SEC=25"
      ].join("\n"),
      { mode: 0o600 }
    );
    const dryFromEnv = spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, segName], {
      env: { PATH: process.env.PATH, WAL_ARCHIVE_ENV_FILE: walEnvFile },
      encoding: "utf8"
    });
    assert.equal(dryFromEnv.status, 0, dryFromEnv.stderr);
    const planFromEnv = JSON.parse(dryFromEnv.stdout);
    assert.equal(planFromEnv.objectKey, `wal/pg16-custom/jgzg-prod-primary/${segName}`);
    assert.equal(planFromEnv.timeoutSec, 25);

    const dryRestoreFromEnv = spawnSync(
      "bash",
      [WAL_RESTORE_SH, "--dry-run", segName, join(workDir, "dest.wal")],
      {
        env: { PATH: process.env.PATH, WAL_ARCHIVE_ENV_FILE: walEnvFile },
        encoding: "utf8"
      }
    );
    assert.equal(dryRestoreFromEnv.status, 0, dryRestoreFromEnv.stderr);
    const restorePlan = JSON.parse(dryRestoreFromEnv.stdout);
    assert.equal(restorePlan.objectKey, `wal/pg16-custom/jgzg-prod-primary/${segName}`);
    assert.equal(restorePlan.timeoutSec, 25);

    // Explicit process env overrides file value
    const dryOverride = spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, segName], {
      env: {
        PATH: process.env.PATH,
        WAL_ARCHIVE_ENV_FILE: walEnvFile,
        WAL_ARCHIVE_HOST_TAG: "explicit-override-host"
      },
      encoding: "utf8"
    });
    assert.equal(dryOverride.status, 0, dryOverride.stderr);
    assert.equal(
      JSON.parse(dryOverride.stdout).objectKey,
      `wal/pg16-custom/explicit-override-host/${segName}`
    );

    // Rejects world/group-readable wal-archive.env (0644)
    chmodSync(walEnvFile, 0o644);
    assert.notEqual(
      spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, segName], {
        env: { PATH: process.env.PATH, WAL_ARCHIVE_ENV_FILE: walEnvFile },
        encoding: "utf8"
      }).status,
      0
    );
    chmodSync(walEnvFile, 0o600);

    // 2. Rejects unsafe path-traversal WAL filename
    assert.notEqual(
      spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, "../evil"], { encoding: "utf8" }).status,
      0
    );

    // 3. Mock uploader success & fail-closed non-zero on error
    const uploadRecord = join(workDir, "upload.log");
    const mockUploader = join(workDir, "mock-uploader.sh");
    writeFileSync(
      mockUploader,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'printf "%s\\n" "$*" > "${UPLOAD_RECORD}"',
        'if [[ "${FAIL_UPLOAD:-false}" == "true" ]]; then echo "simulated COS 503" >&2; exit 1; fi'
      ].join("\n")
    );
    chmodSync(mockUploader, 0o755);

    assert.equal(
      spawnSync("bash", [WAL_ARCHIVE_SH, walFile, segName], {
        env: {
          ...process.env,
          WAL_ARCHIVE_ENV_FILE: walEnvFile,
          WAL_UPLOADER_CMD: mockUploader,
          UPLOAD_RECORD: uploadRecord,
          FAIL_UPLOAD: "false"
        },
        encoding: "utf8"
      }).status,
      0
    );
    assert.notEqual(
      spawnSync("bash", [WAL_ARCHIVE_SH, walFile, segName], {
        env: {
          ...process.env,
          WAL_ARCHIVE_ENV_FILE: walEnvFile,
          WAL_UPLOADER_CMD: mockUploader,
          UPLOAD_RECORD: uploadRecord,
          FAIL_UPLOAD: "true"
        },
        encoding: "utf8"
      }).status,
      0
    );

    // 4. restore-wal-from-cos.sh success (atomic link+unlink), not-found (exit 1), corrupt (exit 2)
    const mockDownloader = join(workDir, "mock-downloader.sh");
    writeFileSync(
      mockDownloader,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'dest=""; sha_out=""',
        "while (( $# > 0 )); do",
        '  case "$1" in',
        '    --dest) dest=$2; shift 2 ;;',
        '    --sha256-out) sha_out=$2; shift 2 ;;',
        "    *) shift 2 ;;",
        "  esac",
        "done",
        'if [[ "${DL_MODE}" == "notfound" ]]; then exit 44; fi',
        'cp "${SOURCE_WAL}" "$dest"',
        'if [[ "${DL_MODE}" == "corrupt" ]]; then printf "%064d\\n" 0 > "$sha_out"; else printf "%s\\n" "${SOURCE_SHA}" > "$sha_out"; fi'
      ].join("\n")
    );
    chmodSync(mockDownloader, 0o755);

    const destOk = join(workDir, "restored.wal");
    assert.equal(
      spawnSync("bash", [WAL_RESTORE_SH, segName, destOk], {
        env: {
          ...process.env,
          WAL_ARCHIVE_ENV_FILE: walEnvFile,
          WAL_DOWNLOADER_CMD: mockDownloader,
          SOURCE_WAL: walFile,
          SOURCE_SHA: expectedDigest,
          DL_MODE: "ok"
        },
        encoding: "utf8"
      }).status,
      0
    );
    assert.deepEqual(readFileSync(destOk), walBytes);
    assert.equal(lstatSync(destOk).isFile(), true);

    assert.equal(
      spawnSync("bash", [WAL_RESTORE_SH, "000000010000000000000099", join(workDir, "missing.wal")], {
        env: {
          ...process.env,
          WAL_ARCHIVE_ENV_FILE: walEnvFile,
          WAL_DOWNLOADER_CMD: mockDownloader,
          SOURCE_WAL: walFile,
          SOURCE_SHA: expectedDigest,
          DL_MODE: "notfound"
        },
        encoding: "utf8"
      }).status,
      1
    );

    const corruptDest = join(workDir, "corrupt.wal");
    assert.equal(
      spawnSync("bash", [WAL_RESTORE_SH, segName, corruptDest], {
        env: {
          ...process.env,
          WAL_ARCHIVE_ENV_FILE: walEnvFile,
          WAL_DOWNLOADER_CMD: mockDownloader,
          SOURCE_WAL: walFile,
          SOURCE_SHA: expectedDigest,
          DL_MODE: "corrupt"
        },
        encoding: "utf8"
      }).status,
      2
    );
    assert.equal(existsSync(corruptDest), false);

    // 5. pitr-restore-drill.sh --dry-run
    const drillDry = spawnSync("bash", [PITR_DRILL_SH, "--dry-run"], { encoding: "utf8" });
    assert.equal(drillDry.status, 0, drillDry.stderr);
    assert.match(drillDry.stdout, /DRY-RUN 隔离 PITR 演练计划校验通过/u);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("cos-wal-transfer.mjs signs all PUT headers in strict ASCII order, supports idempotent pre-HEAD, refuses conflicting overwrite, and fails closed on missing ETag", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-cos-wal-unit-"));
  const config = {
    bucket: "jiangkong-prod-db-backups-1438687719",
    region: "ap-chengdu",
    secretId: "test-wal-archive-secret-id",
    secretKey: "test-wal-archive-secret-key-for-unit-tests"
  };

  try {
    assert.deepEqual(validateWalCosConfig(config), config);

    // 1. COS V5 Authorization signs all 6 PUT headers in strict ASCII order with literal ';'
    const auth = createCosAuthorization({
      method: "PUT",
      canonicalPath: "/wal/pg16/jgzg-prod/000000010000000000000010",
      host: "jiangkong-prod-db-backups-1438687719.cos.ap-chengdu.myqcloud.com",
      headers: {
        "x-cos-server-side-encryption": "AES256",
        "x-cos-meta-sha256": "a".repeat(64),
        "content-type": "application/octet-stream",
        "content-md5": "abc+def==",
        "content-length": "21"
      },
      secretId: config.secretId,
      secretKey: config.secretKey,
      nowSeconds: 1_700_000_000
    });
    assert.match(
      auth,
      /q-header-list=content-length;content-md5;content-type;host;x-cos-meta-sha256;x-cos-server-side-encryption&q-url-param-list=&q-signature=[0-9a-f]{40}$/u
    );
    assert.match(auth, /q-sign-time=1700000000;1700000600&q-key-time=1700000000;1700000600/u);

    const walFile = join(workDir, "000000010000000000000010");
    const payload = Buffer.from("pg16-wal-binary-chunk");
    writeFileSync(walFile, payload, { mode: 0o600 });
    const digest = sha256(payload);
    const md5Hex = createHash("md5").update(payload).digest("hex");

    // 2. Fresh upload: pre-HEAD (404) -> PUT (signed 6 headers) -> post-HEAD (200)
    const calls = [];
    let headCount = 0;
    const freshFetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (init.method === "HEAD") {
        headCount += 1;
        if (headCount === 1) return new Response(null, { status: 404 });
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(payload.length),
            "x-cos-meta-sha256": digest,
            "x-cos-server-side-encryption": "AES256",
            etag: `"${md5Hex}"`,
            "x-cos-request-id": "req-wal-1"
          }
        });
      }
      if (init.method === "PUT") return new Response(null, { status: 200 });
      throw new Error(`unexpected method ${init.method}`);
    };

    const uploaded = await uploadWalSegment({
      config,
      file: walFile,
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
      expectedSha256: digest,
      fetchImpl: freshFetch,
      nowSeconds: 1_700_000_000
    });
    assert.deepEqual(
      calls.map((c) => c.init.method),
      ["HEAD", "PUT", "HEAD"]
    );
    assert.match(
      calls[1].init.headers.Authorization,
      /q-header-list=content-length;content-md5;content-type;host;x-cos-meta-sha256;x-cos-server-side-encryption/u
    );
    assert.equal(uploaded.idempotentHit, false);
    assert.equal(uploaded.encryption, "AES256");

    // 3. Idempotent re-archive: pre-HEAD returns matching 200 -> NO PUT issued
    const idemMethods = [];
    const idemResult = await uploadWalSegment({
      config,
      file: walFile,
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
      expectedSha256: digest,
      fetchImpl: async (_url, init) => {
        idemMethods.push(init.method);
        return new Response(null, {
          status: 200,
          headers: {
            "content-length": String(payload.length),
            "x-cos-meta-sha256": digest,
            "x-cos-server-side-encryption": "AES256",
            etag: `"${md5Hex}"`
          }
        });
      }
    });
    assert.deepEqual(idemMethods, ["HEAD"]);
    assert.equal(idemResult.idempotentHit, true);

    // 4. Conflicting remote segment on pre-HEAD -> fails closed without issuing PUT
    const conflictMethods = [];
    await assert.rejects(
      uploadWalSegment({
        config,
        file: walFile,
        objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
        expectedSha256: digest,
        fetchImpl: async (_url, init) => {
          conflictMethods.push(init.method);
          return new Response(null, {
            status: 200,
            headers: {
              "content-length": String(payload.length),
              "x-cos-meta-sha256": "b".repeat(64),
              "x-cos-server-side-encryption": "AES256",
              etag: `"${md5Hex}"`
            }
          });
        }
      }),
      /refusing to overwrite/u
    );
    assert.deepEqual(conflictMethods, ["HEAD"]);

    // 5. Missing ETag on post-HEAD -> fails closed!
    let missingEtagHeadCount = 0;
    await assert.rejects(
      uploadWalSegment({
        config,
        file: walFile,
        objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
        expectedSha256: digest,
        fetchImpl: async (_url, init) => {
          if (init.method === "PUT") return new Response(null, { status: 200 });
          missingEtagHeadCount += 1;
          if (missingEtagHeadCount === 1) return new Response(null, { status: 404 });
          return new Response(null, {
            status: 200,
            headers: {
              "content-length": String(payload.length),
              "x-cos-meta-sha256": digest,
              "x-cos-server-side-encryption": "AES256"
            }
          });
        }
      }),
      /missing or mismatched ETag/u
    );

    // 6. downloadWalSegment: 404 returns { found: false }, 200 verifies SHA-256 & refuses overwrite
    const notFound = await downloadWalSegment({
      config,
      destination: join(workDir, "missing.wal"),
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000099",
      fetchImpl: async () => new Response(null, { status: 404 })
    });
    assert.equal(notFound.found, false);

    const dest = join(workDir, "restored-ok.wal");
    const downloaded = await downloadWalSegment({
      config,
      destination: dest,
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
      fetchImpl: async () =>
        new Response(payload, {
          status: 200,
          headers: { "x-cos-meta-sha256": digest }
        })
    });
    assert.equal(downloaded.found, true);
    assert.deepEqual(readFileSync(dest), payload);

    await assert.rejects(
      downloadWalSegment({
        config,
        destination: dest,
        objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
        fetchImpl: async () => new Response(payload, { status: 200 })
      }),
      /already exists/u
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test(".github/workflows/secret-scan.yml enforces push to main history scan and pinned SHA-256 against TOFU", () => {
  const workflowPath = join(REPO_ROOT, ".github", "workflows", "secret-scan.yml");
  const content = readFileSync(workflowPath, "utf8");

  const rubyProbe = spawnSync(
    "ruby",
    ["-ryaml", "-e", "YAML.safe_load(File.read(ARGV[0]), permitted_classes: [], aliases: true)", workflowPath],
    { encoding: "utf8" }
  );
  if (!rubyProbe.error) {
    assert.equal(rubyProbe.status, 0, `YAML parse error: ${rubyProbe.stderr}`);
  }

  assert.match(content, /pull_request:\s*\n\s*branches:\s*\[main\]/u);
  assert.match(content, /push:\s*\n\s*branches:\s*\[main\]/u);
  assert.match(content, /workflow_dispatch:/u);
  assert.match(content, /GITLEAKS_LINUX_X64_SHA256:\s*"fa0500f6b7e41d28791ebc680f5dd9899cd42b58629218a5f041efa899151a8e"/u);
  assert.match(content, /gitleaks git --redact --verbose/u);
  assert.match(content, /gitleaks git --redact --verbose --log-opts="HEAD"/u);
  assert.doesNotMatch(content, /--no-git/u);
});

test("stageBundledPrismaCli packages offline executable prisma CLI against pruned @prisma/engines", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-prisma-cli-stage-"));
  try {
    // 1. Synthetic workspace fixture (always runs even without repo node_modules)
    const synRepo = join(workDir, "syn-repo");
    const synPrismaSrc = join(synRepo, "node_modules", "prisma");
    mkdirSync(join(synPrismaSrc, "build"), { recursive: true });
    mkdirSync(join(synRepo, "services", "api"), { recursive: true });
    writeFileSync(join(synRepo, "services", "api", "package.json"), '{"name":"@jiangkong/api"}\n');
    writeFileSync(
      join(synPrismaSrc, "package.json"),
      JSON.stringify({ name: "prisma", version: "5.22.0", dependencies: { "@prisma/engines": "5.22.0" } })
    );
    writeFileSync(
      join(synPrismaSrc, "build", "index.js"),
      '#!/usr/bin/env node\nconst e = require("@prisma/engines"); console.log("prisma:" + e.version);\n',
      { mode: 0o600 }
    );

    const targetModules = join(workDir, "release-api", "node_modules");
    const enginesDir = join(targetModules, ".pnpm", "@prisma+engines@5.22.0", "node_modules", "@prisma", "engines");
    mkdirSync(enginesDir, { recursive: true });
    writeFileSync(join(enginesDir, "package.json"), '{"name":"@prisma/engines","version":"5.22.0"}\n');
    writeFileSync(join(enginesDir, "index.js"), 'module.exports = { version: "5.22.0" };\n');

    stageBundledPrismaCli(synRepo, targetModules);
    const binPath = join(targetModules, ".bin", "prisma");
    assert.equal(lstatSync(binPath).isSymbolicLink(), true);
    const synRun = spawnSync(binPath, ["--version"], { encoding: "utf8" });
    assert.equal(synRun.status, 0, synRun.stderr);
    assert.match(synRun.stdout, /prisma:5\.22\.0/u);

    // 2. Real installed @prisma/engines + prisma CLI offline execution when workspace deps are installed
    const realPrismaPkg = join(REPO_ROOT, "services", "api", "node_modules", "@prisma", "client", "package.json");
    if (existsSync(realPrismaPkg)) {
      const realModules = join(workDir, "real-release-api", "node_modules");
      const realPnpmDir = join(REPO_ROOT, "node_modules", ".pnpm");
      const realEnginesEntry = readdirSync(realPnpmDir).find(
        (entry) =>
          entry.startsWith("@prisma+engines@") &&
          existsSync(join(realPnpmDir, entry, "node_modules", "@prisma", "engines", "package.json"))
      );
      assert.ok(realEnginesEntry, "expected @prisma+engines entry in repo .pnpm store");
      const destEnginesParent = join(realModules, ".pnpm", realEnginesEntry, "node_modules", "@prisma");
      mkdirSync(destEnginesParent, { recursive: true });
      symlinkSync(
        join(realPnpmDir, realEnginesEntry, "node_modules", "@prisma", "engines"),
        join(destEnginesParent, "engines")
      );
      stageBundledPrismaCli(REPO_ROOT, realModules);
      const realBin = join(realModules, ".bin", "prisma");
      const realRun = spawnSync(realBin, ["--version"], {
        env: { ...process.env, CHECKPOINT_DISABLE: "1" },
        encoding: "utf8"
      });
      assert.equal(realRun.status, 0, realRun.stderr);
      assert.match(realRun.stdout, /^prisma\s+:\s+5\.\d+\.\d+/mu);
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("deploy-production-server.sh refuses on-host install without --bundle and deploys pruned bundle without pnpm or dev node_modules symlinks", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-server-bundle-test-"));
  const serverScript = join(REPO_ROOT, "scripts", "ops", "deploy-production-server.sh");
  const candidateSha = "0123456789abcdef0123456789abcdef01234567";

  try {
    // 1. Without REPO_ROOT_OVERRIDE and without --bundle/RELEASE_BUNDLE_PATH -> fail-closed immediately
    const cleanEnv = { ...process.env, TARGET_SHA: candidateSha };
    delete cleanEnv.REPO_ROOT_OVERRIDE;
    delete cleanEnv.RELEASE_BUNDLE_PATH;
    const refuseOnHost = spawnSync("bash", [serverScript], { env: cleanEnv, encoding: "utf8" });
    assert.notEqual(refuseOnHost.status, 0);
    assert.match(refuseOnHost.stderr, /immutable off-host release bundle/u);

    // Build shared fake bin & fixture
    const fakeBin = join(workDir, "bin");
    const fakeLog = join(workDir, "fake.log");
    mkdirSync(fakeBin, { recursive: true });
    writeFileSync(fakeLog, "");

    const makeExe = (name, body) => {
      const p = join(fakeBin, name);
      writeFileSync(p, `#!/usr/bin/env bash\nset -euo pipefail\n${body}\n`);
      chmodSync(p, 0o755);
    };
    makeExe("sudo", 'while (( $# > 0 )) && [[ "$1" == --* ]]; do shift; done\n"$@"');
    makeExe("systemctl", 'printf "systemctl %s\\n" "$*" >> "${FAKE_LOG}"');
    makeExe("nginx", 'printf "nginx %s\\n" "$*" >> "${FAKE_LOG}"');
    makeExe(
      "git",
      `case "$*" in
        "rev-parse HEAD") printf '${candidateSha}\\n' ;;
        "status --porcelain --untracked-files=normal") ;;
        *) exit 1 ;;
      esac`
    );
    makeExe("pnpm", 'printf "UNEXPECTED_PNPM %s\\n" "$*" >> "${FAKE_LOG}"\nexit 99');
    makeExe(
      "curl",
      'if [[ -f "${API_RUNTIME_DIR}/dist/main.js" ]]; then exit 0; fi\nexit 1'
    );
    makeExe(
      "psql",
      'printf "psql %s\\n" "$*" >> "${FAKE_LOG}"'
    );
    makeExe(
      "pg_dump",
      'out=""; while (( $# > 0 )); do if [[ "$1" == "--file" ]]; then out=$2; shift 2; else shift; fi; done; printf "dump" > "$out"'
    );

    const buildTestBundle = (
      id,
      {
        gitSha = candidateSha,
        platform = process.platform,
        arch = process.arch,
        prodDepsPruned = true,
        tamperExternalSha = false,
        tamperInternalSums = false
      } = {}
    ) => {
      const srcRoot = join(workDir, `src-${id}`);
      const rel = join(srcRoot, "release");
      mkdirSync(join(rel, "api", "dist"), { recursive: true });
      mkdirSync(join(rel, "api", "prisma", "migrations", "20261213000000_init"), { recursive: true });
      mkdirSync(join(rel, "api", "scripts"), { recursive: true });
      mkdirSync(join(rel, "api", "assets"), { recursive: true });
      mkdirSync(join(rel, "api", "node_modules", ".bin"), { recursive: true });
      mkdirSync(join(rel, "api", "node_modules", "@prisma", "client"), { recursive: true });
      mkdirSync(join(rel, "web-admin", "dist"), { recursive: true });
      mkdirSync(join(rel, "scripts", "ops"), { recursive: true });

      writeFileSync(join(rel, "api", "package.json"), '{"name":"@jiangkong/api"}\n');
      writeFileSync(join(rel, "api", "dist", "main.js"), `console.log("${id}");\n`);
      writeFileSync(join(rel, "api", "prisma", "schema.prisma"), 'datasource db { provider = "postgresql" }\n');
      writeFileSync(
        join(rel, "api", "prisma", "migrations", "20261213000000_init", "migration.sql"),
        "SELECT 1;\n"
      );
      for (const sql of [
        "employee-onboarding-runtime-grants.sql",
        "general-procurement-runtime-grants.sql",
        "contract-bank-verification-runtime-grants.sql",
        "operating-ledger-v2-runtime-grants.sql"
      ]) {
        writeFileSync(join(rel, "api", "prisma", sql), "SELECT 1;\n");
      }
      writeFileSync(join(rel, "api", "scripts", "operational-write-freeze-policy.cjs"), "module.exports = {};\n");
      writeFileSync(join(rel, "api", "assets", "font.ttf"), "font-bytes");
      writeFileSync(join(rel, "api", "node_modules", "@prisma", "client", "index.js"), "module.exports = {};\n");
      writeFileSync(
        join(rel, "api", "node_modules", ".bin", "prisma"),
        '#!/usr/bin/env bash\nprintf "bundle-prisma %s\\n" "$*" >> "${FAKE_LOG}"\n',
        { mode: 0o755 }
      );
      chmodSync(join(rel, "api", "node_modules", ".bin", "prisma"), 0o755);
      writeFileSync(join(rel, "web-admin", "dist", "index.html"), `<html>${id}</html>\n`);
      for (const helper of [
        "operating-ledger-owner-psql.sh",
        "grant-project-participating-company-fence-runtime-role.sh",
        "verify-operating-ledger-runtime-role.sh"
      ]) {
        writeFileSync(
          join(rel, "scripts", "ops", helper),
          `#!/usr/bin/env bash\nprintf "bundle-helper ${helper}\\n" >> "\${FAKE_LOG}"\n`,
          { mode: 0o755 }
        );
        chmodSync(join(rel, "scripts", "ops", helper), 0o755);
      }

      const manifest = {
        schemaVersion: 1,
        releaseId: id,
        gitSha,
        platform,
        arch,
        migrationCount: 410,
        api: { prodDepsPruned, hasPrismaClient: true, hasPrismaCli: true }
      };
      writeFileSync(join(rel, "release-manifest.json"), JSON.stringify(manifest, null, 2));

      const relFiles = [
        "api/assets/font.ttf",
        "api/dist/main.js",
        "api/node_modules/.bin/prisma",
        "api/node_modules/@prisma/client/index.js",
        "api/package.json",
        "api/prisma/contract-bank-verification-runtime-grants.sql",
        "api/prisma/employee-onboarding-runtime-grants.sql",
        "api/prisma/general-procurement-runtime-grants.sql",
        "api/prisma/migrations/20261213000000_init/migration.sql",
        "api/prisma/operating-ledger-v2-runtime-grants.sql",
        "api/prisma/schema.prisma",
        "api/scripts/operational-write-freeze-policy.cjs",
        "release-manifest.json",
        "scripts/ops/grant-project-participating-company-fence-runtime-role.sh",
        "scripts/ops/operating-ledger-owner-psql.sh",
        "scripts/ops/verify-operating-ledger-runtime-role.sh",
        "web-admin/dist/index.html"
      ];
      const sums = relFiles
        .map((relPath) => {
          const digest =
            tamperInternalSums && relPath === "api/dist/main.js"
              ? "0".repeat(64)
              : sha256(readFileSync(join(rel, relPath)));
          return `${digest}  ./${relPath}`;
        })
        .join("\n");
      writeFileSync(join(rel, "SHA256SUMS"), `${sums}\n`);

      const archivePath = join(workDir, `jiangkong-${id}.tar.gz`);
      const tarRes = spawnSync("tar", ["-czf", archivePath, "-C", srcRoot, "release"], { encoding: "utf8" });
      assert.equal(tarRes.status, 0, tarRes.stderr);
      const extDigest = tamperExternalSha ? "f".repeat(64) : sha256(readFileSync(archivePath));
      writeFileSync(`${archivePath}.sha256`, `${extDigest}  jiangkong-${id}.tar.gz\n`);
      return archivePath;
    };

    const setupTargetCase = (name) => {
      const base = join(workDir, name);
      mkdirSync(join(base, "repo", "scripts", "ops", "systemd"), { recursive: true });
      mkdirSync(join(base, "repo", "services", "api", "node_modules"), { recursive: true });
      mkdirSync(join(base, "runtime", "api", "dist"), { recursive: true });
      mkdirSync(join(base, "runtime", "web-admin", "dist"), { recursive: true });
      mkdirSync(join(base, "staging"), { recursive: true });
      mkdirSync(join(base, "rollback"), { recursive: true });
      mkdirSync(join(base, "systemd"), { recursive: true });
      mkdirSync(join(base, "backups"), { recursive: true });

      writeFileSync(join(base, "runtime", "api", "dist", "main.js"), "old-api");
      writeFileSync(join(base, "runtime", "web-admin", "dist", "index.html"), "old-web");
      for (const unit of [
        "jiangkong-draft-retention.service",
        "jiangkong-draft-retention.timer",
        "jiangkong-pristine-draft-deletion-receipt-purge.service",
        "jiangkong-pristine-draft-deletion-receipt-purge.timer"
      ]) {
        writeFileSync(join(base, "repo", "scripts", "ops", "systemd", unit), "[Unit]\n");
      }
      writeFileSync(
        join(base, "api.env"),
        "DATABASE_URL=postgresql://runtime:pw@127.0.0.1:5432/jiangkong\nOPERATING_LEDGER_RUNTIME_ROLE=runtime\n",
        { mode: 0o600 }
      );
      writeFileSync(
        join(base, "db-migration.env"),
        "DATABASE_MIGRATION_URL=postgresql://owner:pw@127.0.0.1:5432/jiangkong\n",
        { mode: 0o600 }
      );
      writeFileSync(
        join(base, "db-backup.env"),
        "DB_BACKUP_COS_SECRET_ID=id\nDB_BACKUP_COS_SECRET_KEY=key\nDB_BACKUP_COS_BUCKET=bk\nDB_BACKUP_COS_REGION=ap-chengdu\n",
        { mode: 0o600 }
      );
      writeFileSync(
        join(base, "db-backup-database.env"),
        "DATABASE_URL=postgresql://reader:pw@127.0.0.1:5432/jiangkong\n",
        { mode: 0o600 }
      );
      writeFileSync(
        join(base, "backup.sh"),
        '#!/usr/bin/env bash\nset -euo pipefail\nf="${BACKUP_DIR}/pre.dump"\nprintf "dump" > "$f"\nprintf "%064d  pre.dump\\n" 0 > "$f.sha256"\nprintf "{}\\n" > "$f.offsite.json"\nprintf "%s\\n" "$f"\n',
        { mode: 0o755 }
      );
      writeFileSync(join(base, "health.sh"), "#!/usr/bin/env bash\nexit 0\n", { mode: 0o755 });

      const env = {
        ...process.env,
        PATH: `${fakeBin}:${process.env.PATH}`,
        FAKE_LOG: fakeLog,
        TARGET_SHA: candidateSha,
        REPO_ROOT_OVERRIDE: join(base, "repo"),
        API_RUNTIME_DIR: join(base, "runtime", "api"),
        WEB_RUNTIME_DIR: join(base, "runtime", "web-admin"),
        API_ENV_FILE: join(base, "api.env"),
        DATABASE_MIGRATION_ENV_FILE: join(base, "db-migration.env"),
        BACKUP_DIR: join(base, "backups"),
        BACKUP_SCRIPT: join(base, "backup.sh"),
        BACKUP_RUN_AS_ROOT: "false",
        DB_BACKUP_ENV_FILE: join(base, "db-backup.env"),
        DB_BACKUP_DATABASE_ENV_FILE: join(base, "db-backup-database.env"),
        RUNTIME_HEALTH_SCRIPT: join(base, "health.sh"),
        SYSTEMD_UNIT_DIR: join(base, "systemd"),
        STAGING_PARENT_DIR: join(base, "staging"),
        ROLLBACK_PARENT_DIR: join(base, "rollback"),
        DEPLOY_EVIDENCE_DIR: join(base, "evidence"),
        EXTERNAL_CANARY_ENABLED: "false",
        HEALTH_ATTEMPTS: "1"
      };
      return { base, env };
    };

    // Provide stat override in fakeBin for 0:0:600 migration env check
    const realStat = spawnSync("which", ["stat"], { encoding: "utf8" }).stdout.trim() || "/usr/bin/stat";
    writeFileSync(
      join(fakeBin, "stat"),
      `#!/usr/bin/env bash\nif [[ "\${1:-}:\${2:-}" == "-c:%u:%g:%a" ]]; then printf "0:0:600\\n"; exit 0; fi\nexec ${JSON.stringify(realStat)} "$@"\n`,
      { mode: 0o755 }
    );
    chmodSync(join(fakeBin, "stat"), 0o755);

    // 2. Rejects tampered external .sha256, tampered internal SHA256SUMS, wrong SHA, wrong platform, and unpruned bundle
    for (const [label, opts, pattern] of [
      ["bad-ext", { tamperExternalSha: true }, /external \.sha256 mismatch/u],
      ["bad-sums", { tamperInternalSums: true }, /(FAILED|did NOT match|checksum)/iu],
      ["bad-sha", { gitSha: "f".repeat(40) }, /gitSha mismatch/u],
      ["bad-arch", { platform: "plan9", arch: "mips" }, /does not match host/u],
      ["unpruned", { prodDepsPruned: false }, /prodDepsPruned === true/u]
    ]) {
      const badBundle = buildTestBundle(label, opts);
      const { base, env } = setupTargetCase(`case-${label}`);
      writeFileSync(fakeLog, "");
      const res = spawnSync("bash", [serverScript, "--bundle", badBundle], { env, encoding: "utf8" });
      assert.notEqual(res.status, 0, `${label} must fail`);
      assert.match(res.stderr, pattern);
      assert.equal(readFileSync(join(base, "runtime", "api", "dist", "main.js"), "utf8"), "old-api");
      assert.doesNotMatch(readFileSync(fakeLog, "utf8"), /systemctl stop|UNEXPECTED_PNPM/u);
    }

    // 3. Valid --bundle deploys real pruned node_modules (no dev symlink!), calls bundle prisma CLI, and never calls pnpm
    const goodBundle = buildTestBundle("good-01");
    const { base, env } = setupTargetCase("case-good");
    writeFileSync(fakeLog, "");
    const okRes = spawnSync("bash", [serverScript, "--bundle", goodBundle], { env, encoding: "utf8" });
    assert.equal(okRes.status, 0, `${okRes.stdout}\n${okRes.stderr}`);

    const logText = readFileSync(fakeLog, "utf8");
    assert.doesNotMatch(logText, /UNEXPECTED_PNPM/u);
    assert.match(logText, /bundle-prisma migrate deploy --schema=.*\/release\/api\/prisma\/schema\.prisma/u);
    assert.match(logText, /bundle-helper operating-ledger-owner-psql\.sh/u);
    assert.match(logText, /bundle-helper verify-operating-ledger-runtime-role\.sh/u);

    const installedNodeModules = join(base, "runtime", "api", "node_modules");
    assert.equal(lstatSync(installedNodeModules).isSymbolicLink(), false);
    assert.equal(lstatSync(installedNodeModules).isDirectory(), true);
    assert.equal(
      readFileSync(join(installedNodeModules, "@prisma", "client", "index.js"), "utf8"),
      "module.exports = {};\n"
    );
    assert.match(readFileSync(join(base, "runtime", "api", "dist", "main.js"), "utf8"), /good-01/u);
    assert.equal(readFileSync(join(base, "runtime", "api", "assets", "font.ttf"), "utf8"), "font-bytes");
    assert.equal(readFileSync(join(base, "runtime", "web-admin", "dist", "index.html"), "utf8"), "<html>good-01</html>\n");
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
