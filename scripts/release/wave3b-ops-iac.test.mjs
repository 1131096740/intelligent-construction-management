import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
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
  downloadWalSegment,
  uploadWalSegment,
  validateWalCosConfig
} from "../../deploy/postgresql/wal-archive/cos-wal-transfer.mjs";
import { packageReleaseBundle, shouldExcludeApiDistFile } from "./package-release-bundle.mjs";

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

function createSyntheticBundle(workDir, releaseId, { tamperSha256 = false } = {}) {
  const srcRoot = join(workDir, `bundle-src-${releaseId}`);
  const relRoot = join(srcRoot, "release");
  mkdirSync(join(relRoot, "api", "dist"), { recursive: true });
  mkdirSync(join(relRoot, "api", "prisma", "migrations", "20260101000000_init"), {
    recursive: true
  });
  mkdirSync(join(relRoot, "web-admin", "dist", "assets"), { recursive: true });

  writeFileSync(join(relRoot, "api", "dist", "main.js"), `console.log("${releaseId}");\n`);
  writeFileSync(join(relRoot, "api", "prisma", "schema.prisma"), "datasource db { provider = \"postgresql\" }\n");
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
      const effectiveDigest = tamperSha256 && relPath === "api/dist/main.js" ? "0".repeat(64) : digest;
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

function setupBlueGreenSandbox(workDir, { includeJxc = true, nginxTestFail = false, readinessCode = "200" } = {}) {
  const baseDir = join(workDir, "srv-jiangkong");
  const releasesDir = join(baseDir, "releases");
  const slotsDir = join(baseDir, "slots");
  const stateDir = join(baseDir, "state");
  const slotEnvDir = join(workDir, "etc-jiangkong");
  const nginxDir = join(workDir, "etc-nginx");
  const fakeBin = join(workDir, "fake-bin");
  const cmdLog = join(workDir, "commands.log");

  mkdirSync(releasesDir, { recursive: true });
  mkdirSync(slotsDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  mkdirSync(slotEnvDir, { recursive: true });
  mkdirSync(nginxDir, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  writeFileSync(cmdLog, "");

  // Seed an existing previous release so rollback and active-slot detection work cleanly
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
          "server {",
          "  location = /jxc/api/v1/sso/callback { proxy_pass http://127.0.0.1:18732/jxc/api/v1/sso/callback; }",
          "  location ^~ /jxc/ { proxy_pass http://127.0.0.1:18732; }",
          "  location ^~ /api/ { proxy_pass http://jiangkong_api_active/; }",
          "}"
        ].join("\n")
      : "server { location ^~ /api/ { proxy_pass http://jiangkong_api_active/; } }\n"
  );

  // Fake systemctl / nginx / curl inside sandbox PATH
  const systemctlMock = join(fakeBin, "systemctl");
  writeFileSync(
    systemctlMock,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      'slot_env_val=""',
      'if [[ "${2:-}" == jiangkong-api@*.service ]]; then',
      '  port="${2#jiangkong-api@}"; port="${port%.service}"',
      '  if [[ -f "${SLOT_ENV_DIR}/slot-${port}.env" ]]; then',
      '    slot_env_val="$(grep "^BACKGROUND_WORKERS_ENABLED=" "${SLOT_ENV_DIR}/slot-${port}.env" | tail -n 1)"',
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
      MOCK_NGINX_TEST_FAIL: nginxTestFail ? "true" : "false",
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

test(".github/workflows/build-release-bundle.yml is valid YAML and enforces off-host release invariants", () => {
  const workflowPath = join(REPO_ROOT, ".github", "workflows", "build-release-bundle.yml");
  const content = readFileSync(workflowPath, "utf8");

  // Validate YAML syntax with ruby's stdlib Psych parser when available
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
  assert.match(content, /node-version:\s*20/u);
  assert.match(content, /version:\s*9\.15\.9/u);
  assert.match(content, /actions\/checkout@[0-9a-f]{40}/u);
  assert.match(content, /pnpm\/action-setup@[0-9a-f]{40}/u);
  assert.match(content, /actions\/setup-node@[0-9a-f]{40}/u);
  assert.match(content, /actions\/upload-artifact@[0-9a-f]{40}/u);
  assert.match(content, /node scripts\/release\/package-release-bundle\.mjs/u);
  assert.match(content, /sha256sum -c SHA256SUMS/u);
  assert.match(content, /find "\$verify_dir\/release\/api\/dist" -name '\*\.d\.ts'/u);
});

test("production IaC templates preserve jxc-erp, memory caps, security headers, and WAL encryption", () => {
  const siteConf = readFileSync(join(DEPLOY_DIR, "nginx", "jiangkong-site.conf.example"), "utf8");
  assert.match(siteConf, /location\s+\^~\s+\/jxc\//u);
  assert.match(siteConf, /location\s+=\s+\/jxc\/api\/v1\/sso\/callback/u);
  assert.match(siteConf, /127\.0\.0\.1:18732/u);
  assert.match(siteConf, /ssl_protocols\s+TLSv1\.2\s+TLSv1\.3;/u);
  assert.match(siteConf, /gzip\s+on;/u);
  assert.match(siteConf, /gzip_static\s+on;/u);
  assert.match(siteConf, /gzip_types/u);
  assert.match(siteConf, /immutable/u);
  assert.match(siteConf, /Strict-Transport-Security/u);
  assert.match(siteConf, /X-Content-Type-Options/u);
  assert.match(siteConf, /X-Frame-Options/u);
  assert.match(siteConf, /Referrer-Policy/u);
  assert.match(siteConf, /Permissions-Policy/u);
  assert.match(siteConf, /Content-Security-Policy-Report-Only/u);
  assert.doesNotMatch(siteConf, /^\s*add_header\s+Content-Security-Policy\s+"/mu);
  assert.match(siteConf, /location\s+=\s+\/robots\.txt/u);
  assert.match(siteConf, /Disallow:\s*\//u);
  assert.match(siteConf, /limit_req\s+zone=jgzg_login/u);
  assert.match(siteConf, /limit_conn\s+jgzg_conn/u);
  assert.match(siteConf, /http:\/\/jiangkong_api_active/u);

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
  assert.match(walConf, /Rollback Snippet/u);

  const walArchiver = readFileSync(WAL_ARCHIVE_SH, "utf8");
  assert.match(walArchiver, /x-cos-server-side-encryption/u);
  assert.match(walArchiver, /AES256/u);

  const sysctlConf = readFileSync(join(DEPLOY_DIR, "sysctl", "99-jiangkong.conf.example"), "utf8");
  assert.match(sysctlConf, /^net\.ipv4\.tcp_congestion_control\s*=\s*bbr$/mu);
  assert.match(sysctlConf, /^vm\.swappiness\s*=\s*10$/mu);
});

test("package-release-bundle.mjs supports --dry-run --skip-build and strips .d.ts in full archive packaging", async () => {
  const dryRun = spawnSync(process.execPath, [BUNDLER_MJS, "--dry-run", "--skip-build"], {
    cwd: REPO_ROOT,
    encoding: "utf8"
  });
  assert.equal(dryRun.status, 0, dryRun.stderr);
  const summary = JSON.parse(dryRun.stdout);
  assert.equal(summary.dryRun, true);
  assert.equal(summary.skipBuild, true);
  assert.match(summary.gitSha, /^[0-9a-f]{40}$/u);
  assert.ok(summary.migrationCount >= 380, `unexpected migration count: ${summary.migrationCount}`);

  assert.equal(shouldExcludeApiDistFile("app.module.d.ts"), true);
  assert.equal(shouldExcludeApiDistFile("nested/foo.d.ts.map"), true);
  assert.equal(shouldExcludeApiDistFile("tsconfig.tsbuildinfo"), true);
  assert.equal(shouldExcludeApiDistFile("main.js"), false);

  // Full synthetic bundle test in isolated temp git repo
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

    mkdirSync(join(tempRepo, "services", "api", "dist"), { recursive: true });
    mkdirSync(join(tempRepo, "services", "api", "prisma", "migrations", "20261210000000_test"), {
      recursive: true
    });
    writeFileSync(join(tempRepo, "services", "api", "package.json"), '{"name":"@jiangkong/api"}\n');
    writeFileSync(join(tempRepo, "services", "api", "dist", "main.js"), "console.log('ok');\n");
    writeFileSync(join(tempRepo, "services", "api", "dist", "main.d.ts"), "export {};\n");
    writeFileSync(join(tempRepo, "services", "api", "dist", "tsconfig.tsbuildinfo"), "{}\n");
    writeFileSync(join(tempRepo, "services", "api", "prisma", "schema.prisma"), "datasource db {}\n");
    writeFileSync(
      join(tempRepo, "services", "api", "prisma", "migrations", "20261210000000_test", "migration.sql"),
      "SELECT 1;\n"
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

    assert.equal(existsSync(result.bundlePath), true);
    assert.equal(existsSync(result.checksumPath), true);
    assert.equal(existsSync(result.manifestPath), true);
    assert.equal(result.manifest.api.strippedDtsCount, 1);
    assert.equal(result.manifest.webAdmin.precompressedGzCount, 1);
    assert.equal(result.manifest.webAdmin.precompressedBrCount, 1);

    const extractDir = join(tempRepo, "extracted");
    mkdirSync(extractDir, { recursive: true });
    const untar = spawnSync("tar", ["-xzf", result.bundlePath, "-C", extractDir], {
      encoding: "utf8"
    });
    assert.equal(untar.status, 0, untar.stderr);
    assert.equal(existsSync(join(extractDir, "release", "api", "dist", "main.js")), true);
    assert.equal(existsSync(join(extractDir, "release", "api", "dist", "main.d.ts")), false);
    assert.equal(existsSync(join(extractDir, "release", "api", "dist", "tsconfig.tsbuildinfo")), false);
    assert.equal(existsSync(join(extractDir, "release", "SHA256SUMS")), true);
  } finally {
    rmSync(tempRepo, { recursive: true, force: true });
  }
});

test("deploy-blue-green.sh executes dry-run, guards jxc-erp/checksums/readiness/nginx-t, and runs zero-overlap worker handoff", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-bg-test-"));
  try {
    const bundlePath = createSyntheticBundle(workDir, "20261210T120000Z-new111111111");
    const tamperedBundle = createSyntheticBundle(workDir, "20261210T120001Z-bad222222222", {
      tamperSha256: true
    });

    // 1. Dry-run succeeds cleanly without mutating filesystem
    const drySandbox = setupBlueGreenSandbox(join(workDir, "case-dry"));
    const dryRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", bundlePath], {
      env: drySandbox.env,
      encoding: "utf8"
    });
    assert.equal(dryRes.status, 0, dryRes.stderr);
    assert.match(dryRes.stdout, /DRY-RUN 预演通过/u);
    assert.match(dryRes.stdout, /jxc-erp 127\.0\.0\.1:18732 保留/u);
    assert.equal(readFileSync(drySandbox.cmdLog, "utf8"), "");

    // 2. Fails closed when Nginx site config drops jxc-erp
    const noJxcSandbox = setupBlueGreenSandbox(join(workDir, "case-nojxc"), { includeJxc: false });
    const noJxcRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", bundlePath], {
      env: noJxcSandbox.env,
      encoding: "utf8"
    });
    assert.notEqual(noJxcRes.status, 0);
    assert.match(noJxcRes.stderr, /jxc-erp/u);

    // 3. Fails closed on tampered SHA256SUMS
    const badShaRes = spawnSync(
      "bash",
      [BLUE_GREEN_DEPLOY, "--dry-run", "--bundle", tamperedBundle],
      { env: drySandbox.env, encoding: "utf8" }
    );
    assert.notEqual(badShaRes.status, 0);

    // 4. Fails closed when standby readiness returns 503 (live slot 3000 & current-web untouched)
    const unhealthySandbox = setupBlueGreenSandbox(join(workDir, "case-unhealthy"), {
      readinessCode: "503"
    });
    const unhealthyRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
      env: unhealthySandbox.env,
      encoding: "utf8"
    });
    assert.notEqual(unhealthyRes.status, 0);
    assert.match(readFileSync(unhealthySandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3000/u);
    assert.equal(
      readlinkSync(join(unhealthySandbox.baseDir, "current-web")),
      join(unhealthySandbox.prevRelease, "web-admin")
    );

    // 5. Reverts Nginx upstream & current-web symlink when nginx -t fails
    const badNginxSandbox = setupBlueGreenSandbox(join(workDir, "case-badnginx"), {
      nginxTestFail: true
    });
    const badNginxRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
      env: badNginxSandbox.env,
      encoding: "utf8"
    });
    assert.notEqual(badNginxRes.status, 0);
    assert.match(readFileSync(badNginxSandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3000/u);
    assert.equal(
      readlinkSync(join(badNginxSandbox.baseDir, "current-web")),
      join(badNginxSandbox.prevRelease, "web-admin")
    );

    // 6. Full mocked 0ms cutover + zero-overlap worker handoff
    const liveSandbox = setupBlueGreenSandbox(join(workDir, "case-live"));
    const liveRes = spawnSync("bash", [BLUE_GREEN_DEPLOY, "--bundle", bundlePath], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.equal(liveRes.status, 0, `${liveRes.stdout}\n${liveRes.stderr}`);

    const cmdLines = readFileSync(liveSandbox.cmdLog, "utf8").trim().split("\n");
    const idxStart3001 = cmdLines.findIndex((line) =>
      line.includes("systemctl start jiangkong-api@3001.service BACKGROUND_WORKERS_ENABLED=false")
    );
    const idxStop3000 = cmdLines.findIndex((line) =>
      line.includes("systemctl stop jiangkong-api@3000.service")
    );
    const idxStart3000 = cmdLines.findIndex((line) =>
      line.includes("systemctl start jiangkong-api@3000.service BACKGROUND_WORKERS_ENABLED=true")
    );
    const idxStop3001 = cmdLines.findIndex((line) =>
      line.includes("systemctl stop jiangkong-api@3001.service")
    );
    assert.ok(idxStart3001 >= 0, `missing standby start with workers=false:\n${cmdLines.join("\n")}`);
    assert.ok(idxStop3000 > idxStart3001, "old slot 3000 must stop after standby cutover");
    assert.ok(idxStart3000 > idxStop3000, "new slot 3000 with workers=true must start ONLY after old slot 3000 stopped");
    assert.ok(idxStop3001 > idxStart3000, "standby slot 3001 must stop after primary promotion");

    const finalState = JSON.parse(
      readFileSync(join(liveSandbox.stateDir, "current-release.json"), "utf8")
    );
    assert.equal(finalState.releaseId, "20261210T120000Z-new111111111");
    assert.equal(finalState.activeSlot, 3000);
    assert.match(readFileSync(liveSandbox.upstreamConf, "utf8"), /127\.0\.0\.1:3000/u);
    assert.equal(
      readlinkSync(join(liveSandbox.baseDir, "current-web")),
      join(liveSandbox.releasesDir, "20261210T120000Z-new111111111", "web-admin")
    );

    // 7. Rollback dry-run & live rollback back to previous release
    const rbDry = spawnSync("bash", [BLUE_GREEN_ROLLBACK, "--dry-run"], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.equal(rbDry.status, 0, rbDry.stderr);
    assert.match(rbDry.stdout, /DRY-RUN 回滚预演通过/u);

    // Simulate migration boundary: must refuse without --allow-post-migration-rollback
    writeFileSync(
      join(liveSandbox.stateDir, "current-release.json"),
      JSON.stringify({ ...finalState, migrationsApplied: true })
    );
    const rbBlocked = spawnSync("bash", [BLUE_GREEN_ROLLBACK], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.notEqual(rbBlocked.status, 0);
    assert.match(rbBlocked.stderr, /Prisma 迁移/u);

    // With --allow-post-migration-rollback, instant rollback succeeds
    const rbLive = spawnSync("bash", [BLUE_GREEN_ROLLBACK, "--allow-post-migration-rollback"], {
      env: liveSandbox.env,
      encoding: "utf8"
    });
    assert.equal(rbLive.status, 0, `${rbLive.stdout}\n${rbLive.stderr}`);
    assert.equal(
      readlinkSync(join(liveSandbox.baseDir, "current-web")),
      join(liveSandbox.prevRelease, "web-admin")
    );
    const rolledState = JSON.parse(
      readFileSync(join(liveSandbox.stateDir, "current-release.json"), "utf8")
    );
    assert.equal(rolledState.releaseId, "20261209T000000Z-prev00000000");
  } finally {
    // Make immutable release dirs writable again before cleanup
    spawnSync("chmod", ["-R", "u+w", workDir]);
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("archive-wal-to-cos.sh, restore-wal-from-cos.sh, and pitr-restore-drill.sh enforce fail-closed WAL & PITR contracts", () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-wal-test-"));
  try {
    const segName = "000000010000000000000042";
    const walFile = join(workDir, segName);
    const walBytes = Buffer.from("synthetic-pg16-wal-segment-payload-for-test");
    writeFileSync(walFile, walBytes);
    const expectedDigest = sha256(walBytes);

    // 1. archive-wal-to-cos.sh --dry-run
    const dryArchive = spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, segName], {
      env: { ...process.env, WAL_ARCHIVE_HOST_TAG: "jgzg-prod" },
      encoding: "utf8"
    });
    assert.equal(dryArchive.status, 0, dryArchive.stderr);
    const plan = JSON.parse(dryArchive.stdout);
    assert.equal(plan.dryRun, true);
    assert.equal(plan.objectKey, `wal/pg16/jgzg-prod/${segName}`);
    assert.equal(plan.sha256, expectedDigest);
    assert.equal(plan.headers["x-cos-server-side-encryption"], "AES256");
    assert.equal(plan.timeoutSec, 30);

    // 2. archive-wal-to-cos.sh rejects path traversal filenames
    const badName = spawnSync("bash", [WAL_ARCHIVE_SH, "--dry-run", walFile, "../evil"], {
      encoding: "utf8"
    });
    assert.notEqual(badName.status, 0);

    // 3. archive-wal-to-cos.sh succeeds with mock uploader & FAILS CLOSED on uploader error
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

    const okUpload = spawnSync("bash", [WAL_ARCHIVE_SH, walFile, segName], {
      env: {
        ...process.env,
        WAL_ARCHIVE_HOST_TAG: "jgzg-prod",
        WAL_UPLOADER_CMD: mockUploader,
        UPLOAD_RECORD: uploadRecord,
        FAIL_UPLOAD: "false"
      },
      encoding: "utf8"
    });
    assert.equal(okUpload.status, 0, okUpload.stderr);
    const uploaderArgs = readFileSync(uploadRecord, "utf8");
    assert.match(uploaderArgs, /--sse AES256/u);
    assert.match(uploaderArgs, new RegExp(`--sha256 ${expectedDigest}`, "u"));
    assert.match(uploaderArgs, new RegExp(`--object-key wal/pg16/jgzg-prod/${segName}`, "u"));

    const failedUpload = spawnSync("bash", [WAL_ARCHIVE_SH, walFile, segName], {
      env: {
        ...process.env,
        WAL_ARCHIVE_HOST_TAG: "jgzg-prod",
        WAL_UPLOADER_CMD: mockUploader,
        UPLOAD_RECORD: uploadRecord,
        FAIL_UPLOAD: "true"
      },
      encoding: "utf8"
    });
    assert.notEqual(
      failedUpload.status,
      0,
      "archive-wal-to-cos.sh MUST exit non-zero on upload error so PG16 retries safely"
    );

    // 4. restore-wal-from-cos.sh --dry-run, success, not-found (exit 1), and checksum mismatch (exit 2)
    const destOk = join(workDir, "restored.wal");
    const dryRestore = spawnSync("bash", [WAL_RESTORE_SH, "--dry-run", segName, destOk], {
      env: { ...process.env, WAL_ARCHIVE_HOST_TAG: "jgzg-prod" },
      encoding: "utf8"
    });
    assert.equal(dryRestore.status, 0, dryRestore.stderr);
    assert.equal(JSON.parse(dryRestore.stdout).objectKey, `wal/pg16/jgzg-prod/${segName}`);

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

    const okRestore = spawnSync("bash", [WAL_RESTORE_SH, segName, destOk], {
      env: {
        ...process.env,
        WAL_ARCHIVE_HOST_TAG: "jgzg-prod",
        WAL_DOWNLOADER_CMD: mockDownloader,
        SOURCE_WAL: walFile,
        SOURCE_SHA: expectedDigest,
        DL_MODE: "ok"
      },
      encoding: "utf8"
    });
    assert.equal(okRestore.status, 0, okRestore.stderr);
    assert.deepEqual(readFileSync(destOk), walBytes);

    const notFoundRestore = spawnSync(
      "bash",
      [WAL_RESTORE_SH, "000000010000000000000099", join(workDir, "missing.wal")],
      {
        env: {
          ...process.env,
          WAL_ARCHIVE_HOST_TAG: "jgzg-prod",
          WAL_DOWNLOADER_CMD: mockDownloader,
          SOURCE_WAL: walFile,
          SOURCE_SHA: expectedDigest,
          DL_MODE: "notfound"
        },
        encoding: "utf8"
      }
    );
    assert.equal(notFoundRestore.status, 1, "missing WAL segment must return standard PG exit 1");

    const corruptDest = join(workDir, "corrupt.wal");
    const corruptRestore = spawnSync("bash", [WAL_RESTORE_SH, segName, corruptDest], {
      env: {
        ...process.env,
        WAL_ARCHIVE_HOST_TAG: "jgzg-prod",
        WAL_DOWNLOADER_CMD: mockDownloader,
        SOURCE_WAL: walFile,
        SOURCE_SHA: expectedDigest,
        DL_MODE: "corrupt"
      },
      encoding: "utf8"
    });
    assert.equal(corruptRestore.status, 2);
    assert.equal(existsSync(corruptDest), false, "corrupted WAL must never be placed at destination");

    // 5. pitr-restore-drill.sh --dry-run
    const drillDry = spawnSync("bash", [PITR_DRILL_SH, "--dry-run"], { encoding: "utf8" });
    assert.equal(drillDry.status, 0, drillDry.stderr);
    assert.match(drillDry.stdout, /DRY-RUN 隔离 PITR 演练计划校验通过/u);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test("cos-wal-transfer.mjs verifies PUT AES256 + HEAD ETag without GET roundtrip and handles 404/mismatch", async () => {
  const workDir = mkdtempSync(join(tmpdir(), "jiangkong-cos-wal-unit-"));
  const config = {
    bucket: "jiangkong-prod-db-backups-1438687719",
    region: "ap-chengdu",
    secretId: "test-wal-archive-secret-id",
    secretKey: "test-wal-archive-secret-key-for-unit-tests"
  };

  try {
    assert.deepEqual(validateWalCosConfig(config), config);

    const walFile = join(workDir, "000000010000000000000010");
    const payload = Buffer.from("pg16-wal-binary-chunk");
    writeFileSync(walFile, payload, { mode: 0o600 });
    const digest = sha256(payload);
    const md5Hex = createHash("md5").update(payload).digest("hex");
    const calls = [];

    const okFetch = async (url, init) => {
      calls.push({ url: String(url), init });
      if (init.method === "PUT") return new Response(null, { status: 200 });
      if (init.method === "HEAD") {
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
      throw new Error(`unexpected method ${init.method}`);
    };

    const uploaded = await uploadWalSegment({
      config,
      file: walFile,
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
      expectedSha256: digest,
      fetchImpl: okFetch,
      nowSeconds: 1_700_000_000
    });
    assert.deepEqual(
      calls.map((c) => c.init.method),
      ["PUT", "HEAD"]
    );
    assert.equal(calls[0].init.headers["x-cos-server-side-encryption"], "AES256");
    assert.equal(uploaded.encryption, "AES256");
    assert.equal(uploaded.etag, md5Hex);

    // Fails closed if HEAD misses AES256
    await assert.rejects(
      uploadWalSegment({
        config,
        file: walFile,
        objectKey: "wal/pg16/jgzg-prod/000000010000000000000010",
        expectedSha256: digest,
        fetchImpl: async (_url, init) =>
          init.method === "PUT"
            ? new Response(null, { status: 200 })
            : new Response(null, {
                status: 200,
                headers: {
                  "content-length": String(payload.length),
                  "x-cos-meta-sha256": digest,
                  etag: `"${md5Hex}"`
                }
              })
      }),
      /AES256 mismatch/u
    );

    // downloadWalSegment returns { found: false } on 404
    const notFound = await downloadWalSegment({
      config,
      destination: join(workDir, "missing.wal"),
      objectKey: "wal/pg16/jgzg-prod/000000010000000000000099",
      fetchImpl: async () => new Response(null, { status: 404 })
    });
    assert.equal(notFound.found, false);

    // downloadWalSegment verifies SHA-256 on 200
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
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});
