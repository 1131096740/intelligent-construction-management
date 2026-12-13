import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile, chmod, mkdir, symlink } from "node:fs/promises";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const localGate = join(root, "scripts", "ops", "run-local-release-gate.sh");
const localDeploy = join(root, "scripts", "ops", "deploy-from-mac.sh");
const localDispatch = join(root, "scripts", "ops", "request-github-deploy.sh");
const localReceipt = join(root, "scripts", "ops", "local-release-receipt.mjs");
const candidateSha = "a".repeat(40);
const requiredChecks = [
  "frozen-dependency-install",
  "prisma-client-generation",
  "ci-orchestration",
  "migration-baseline",
  "production-dependency-audit",
  "workspace-typecheck",
  "web-e2e-typecheck",
  "workspace-lint",
  "business-errors-and-operations-safety",
  "workspace-test",
  "api-and-web-production-build",
  "web-ui-governance",
  "release-manifests",
  "exact-sha-postgresql-16",
  "pol22-readonly-preflight",
  "playwright-p0",
  "playwright-rc06-mock"
];

test("receipt validation reads child stdin and retains exact SHA and gate checks", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-receipt-stdin-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const bytes = await readFile(inputs.receipt, "utf8");
    const validate = (input, sha = candidateSha) => spawnSync(process.execPath, [
      localReceipt, "--validate", "--receipt", "/dev/stdin", "--candidate-sha", sha
    ], { input, encoding: "utf8" });
    assert.equal(validate(bytes).status, 0);
    const legacyOrder = JSON.parse(bytes);
    legacyOrder.checks = ["ci-orchestration", ...legacyOrder.checks.filter((check) => check !== "ci-orchestration")];
    assert.equal(validate(JSON.stringify(legacyOrder)).status, 0);
    const wrongSha = validate(bytes, "b".repeat(40));
    assert.notEqual(wrongSha.status, 0);
    assert.match(wrongSha.stderr, /does not match target SHA/u);
    const incomplete = JSON.parse(bytes);
    incomplete.checks.pop();
    assert.notEqual(validate(JSON.stringify(incomplete)).status, 0);
    const legacyNode20 = JSON.parse(bytes);
    legacyNode20.nodeVersion = "20.20.2";
    assert.notEqual(validate(JSON.stringify(legacyNode20)).status, 0);
    assert.notEqual(validate("{broken-json").status, 0);
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

function runScript(script, args, options = {}) {
  return spawnSync("bash", [script, ...args], {
    cwd: root,
    encoding: "utf8",
    ...options
  });
}

async function writeExecutable(path, source) {
  await writeFile(path, source, "utf8");
  await chmod(path, 0o700);
}

async function writeDeploymentInputs(testRoot, receiptCandidateSha, { complete = true } = {}) {
  const receipt = join(testRoot, "receipt.json");
  const identityFile = join(testRoot, "id_deploy");
  const knownHosts = join(testRoot, "known_hosts");
  const sshLog = join(testRoot, "ssh.log");
  const fakeSsh = join(testRoot, "ssh");

  await writeFile(
    receipt,
    JSON.stringify(
      complete
        ? {
            schemaVersion: 2,
            status: "passed",
            candidateSha: receiptCandidateSha,
            verifiedAt: "2026-08-09T00:00:00Z",
            nodeVersion: "22.24.0",
            pnpmVersion: "9.15.9",
            checks: requiredChecks,
            durationsMs: Object.fromEntries(
              requiredChecks.map((check, index) => [check, 1000 + index])
            )
          }
        : { status: "passed", candidateSha: receiptCandidateSha }
    ),
    "utf8"
  );
  await writeFile(identityFile, "test key\n", "utf8");
  await chmod(identityFile, 0o600);
  await writeFile(knownHosts, "example.test ssh-ed25519 AAAA\n", "utf8");
  await writeExecutable(
    fakeSsh,
    [
      "#!/usr/bin/env bash",
      `printf 'ssh invoked\\n' >> ${JSON.stringify(sshLog)}`,
      "exit 0"
    ].join("\n")
  );

  return { receipt, identityFile, knownHosts, sshLog, fakeSsh };
}

async function writeFakeGit(
  testRoot,
  { head = candidateSha, main = candidateSha, dirty = false } = {}
) {
  const fakeGit = join(testRoot, "git");
  await writeExecutable(
    fakeGit,
    [
      "#!/usr/bin/env bash",
      "case \"$*\" in",
      `  \"rev-parse HEAD\") printf '${head}\\n' ;;`,
      `  \"rev-parse refs/remotes/origin/main\") printf '${main}\\n' ;;`,
      dirty
        ? "  \"status --porcelain=v1 --untracked-files=all\") printf ' M uncommitted.txt\\n' ;;"
        : "  \"status --porcelain=v1 --untracked-files=all\") ;;",
      "  \"fetch --no-tags origin main:refs/remotes/origin/main\") ;;",
      "  cat-file\\ -e\\ *) ;;",
      "  merge-base\\ --is-ancestor\\ *) ;;",
      "  *) printf 'unexpected git arguments: %s\\n' \"$*\" >&2; exit 1 ;;",
      "esac"
    ].join("\n")
  );
  return fakeGit;
}

async function writeFakeGh(testRoot) {
  const ghLog = join(testRoot, "gh.log");
  const fakeGh = join(testRoot, "gh");
  await writeExecutable(
    fakeGh,
    [
      "#!/usr/bin/env bash",
      "printf '%s\\n' \"$@\" >> " + JSON.stringify(ghLog),
      "exit 0"
    ].join("\n")
  );
  return { fakeGh, ghLog };
}

async function writeFakeLocalGateTools(testRoot) {
  const fakeNode = join(testRoot, "node");
  const fakePnpm = join(testRoot, "pnpm");
  const fakeDocker = join(testRoot, "docker");
  const fakeGit = join(testRoot, "git-gate");
  const fakeBash = join(testRoot, "bash");
  const dynamicArgs = join(testRoot, "dynamic-args");
  const pnpmCalls = join(testRoot, "pnpm-calls");
  const dependenciesInstalled = join(testRoot, "dependencies-installed");
  const prismaGenerated = join(testRoot, "prisma-generated");
  await writeExecutable(
    fakeNode,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "if [[ \"${1:-}\" == \"-p\" && \"${2:-}\" == \"process.versions.node\" ]]; then printf '22.24.0\\n'; exit 0; fi",
      `if [[ "\${1:-}" == "-p" && "\${2:-}" == "Date.now()" ]]; then exec ${JSON.stringify(process.execPath)} "$@"; fi`,
      `if [[ "\${1:-}" == */local-release-receipt.mjs ]]; then exec ${JSON.stringify(process.execPath)} "$@"; fi`,
      `if [[ "\${1:-}" == */run-database-dynamic-gate-local.cjs ]]; then printf '%s\\n' "$@" > ${JSON.stringify(dynamicArgs)}; fi`,
      "exit 0"
    ].join("\n")
  );
  await writeExecutable(
    fakePnpm,
    [
      "#!/usr/bin/env bash",
      "set -euo pipefail",
      "if [[ \"${1:-}\" == \"--version\" ]]; then printf '9.15.9\\n'; exit 0; fi",
      `printf '%s\\n' "$*" >> ${JSON.stringify(pnpmCalls)}`,
      "if [[ \"$*\" == \"${JIANGKONG_TEST_FAIL_PNPM_COMMAND:-}\" ]]; then exit 42; fi",
      'case "$*" in',
      `  "install --frozen-lockfile") [[ "\${CI:-}" == "true" ]]; touch ${JSON.stringify(dependenciesInstalled)} ;;`,
      `  "--filter @jiangkong/api exec prisma generate") [[ -f ${JSON.stringify(dependenciesInstalled)} ]]; touch ${JSON.stringify(prismaGenerated)} ;;`,
      `  "test:ci-orchestration") [[ -f ${JSON.stringify(prismaGenerated)} ]] || { echo "Prisma Client is missing in the cold checkout" >&2; exit 43; } ;;`,
      "esac"
    ].join("\n")
  );
  await writeExecutable(
    fakeDocker,
    [
      "#!/usr/bin/env bash",
      "if [[ \"$*\" == \"context inspect --format {{.Endpoints.docker.Host}}\" ]]; then printf 'unix:///var/run/docker.sock\\n'; fi",
      "exit 0"
    ].join("\n")
  );
  await writeExecutable(
    fakeGit,
    [
      "#!/usr/bin/env bash",
      `if [[ "$*" == "rev-parse HEAD" ]]; then printf '${candidateSha}\\n'; exit 0; fi`,
      "if [[ \"$*\" == \"status --porcelain=v1 --untracked-files=all\" ]]; then exit 0; fi",
      "exit 1"
    ].join("\n")
  );
  await writeExecutable(fakeBash, "#!/usr/bin/env bash\nexit 0\n");
  return { fakeNode, fakePnpm, fakeDocker, fakeGit, fakeBash, dynamicArgs, pnpmCalls };
}

function runFakeLocalGate(tools, receipt, extraEnv = {}) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "DATABASE_URL" && !key.endsWith("_DATABASE_URL"))
  );
  return runScript(localGate, ["--receipt", receipt], {
    env: {
      ...env,
      NODE_BIN: tools.fakeNode,
      PNPM_BIN: tools.fakePnpm,
      DOCKER_BIN: tools.fakeDocker,
      GIT_BIN: tools.fakeGit,
      BASH_BIN: tools.fakeBash,
      ...extraEnv
    }
  });
}

test("local release gate refuses a non-Node-22 host before writing a receipt", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-test-"));
  try {
    const fakeNode = join(testRoot, "node");
    const receipt = join(testRoot, "receipt.json");
    await writeExecutable(
      fakeNode,
      "#!/usr/bin/env bash\nif [[ \"$1\" == \"-p\" ]]; then printf '20.20.2\\n'; exit 0; fi\nexit 0\n"
    );

    const result = runScript(localGate, ["--preflight", "--receipt", receipt], {
      env: { ...process.env, NODE_BIN: fakeNode }
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /Node\.js 22 is required/u);
    await assert.rejects(readFile(receipt, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("pnpm forwards local release options without a separator argument", () => {
  const result = spawnSync(process.env.PNPM_BIN ?? "pnpm", ["release:local", "--list-checks"], {
    cwd: root,
    encoding: "utf8"
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /playwright-rc06-mock/u);
});

test("normal deployment dispatch and direct-Mac fallback have distinct package commands", async () => {
  const [packageJsonSource, directMacSource] = await Promise.all([
    readFile(join(root, "package.json"), "utf8"),
    readFile(localDeploy, "utf8")
  ]);
  const packageJson = JSON.parse(packageJsonSource);

  assert.equal(
    packageJson.scripts["deploy:local"],
    "bash scripts/ops/request-github-deploy.sh"
  );
  assert.equal(
    packageJson.scripts["deploy:mac-direct"],
    "bash scripts/ops/deploy-from-mac.sh"
  );
  assert.match(directMacSource, /Usage: pnpm deploy:mac-direct --target-sha/u);
});

test("local release gate runs the API suite in band", async () => {
  const source = await readFile(localGate, "utf8");

  assert.match(source, /run_workspace_tests\(\) \{/u);
  assert.match(
    source,
    /--filter @jiangkong\/api test -- --runInBand/u
  );
  assert.match(source, /run_check workspace-test run_workspace_tests/u);
});

test("release Playwright web servers honor the configured pnpm binary", async () => {
  const [packageJsonSource, ...configs] = await Promise.all([
    readFile(join(root, "apps", "web-admin", "package.json"), "utf8"),
    readFile(join(root, "apps", "web-admin", "playwright.config.ts"), "utf8"),
    readFile(join(root, "apps", "web-admin", "playwright.rc06.config.ts"), "utf8")
  ]);
  const packageJson = JSON.parse(packageJsonSource);

  assert.equal(
    packageJson.scripts["pretest:e2e:rc06:mock"],
    "node ../../scripts/pnpm-workspace.mjs --filter @jiangkong/web-admin build"
  );

  for (const source of configs) {
    assert.match(
      source,
      /const pnpmCommand = JSON\.stringify\(process\.env\.PNPM_BIN \?\? "pnpm"\);/u
    );
    assert.match(source, /\$\{pnpmCommand\} (?:preview|dev)/u);
  }
});

test("release receipt tool serializes an exact per-phase duration ledger", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-receipt-test-"));
  try {
    const durationFile = join(testRoot, "durations.tsv");
    await writeFile(
      durationFile,
      `${requiredChecks.map((check, index) => `${check}\t${index + 1}`).join("\n")}\n`,
      "utf8"
    );

    const result = spawnSync(
      process.execPath,
      [localReceipt, "--durations-json", "--file", durationFile],
      { cwd: root, encoding: "utf8" }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(
      JSON.parse(result.stdout),
      Object.fromEntries(requiredChecks.map((check, index) => [check, index + 1]))
    );
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("cold local release prepares dependencies before CI and writes all 17 phase durations", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-test-"));
  try {
    const receipt = join(testRoot, "receipt.json");
    const tools = await writeFakeLocalGateTools(testRoot);
    const result = runFakeLocalGate(tools, receipt);

    assert.equal(result.status, 0, result.stderr);
    const parsed = JSON.parse(await readFile(receipt, "utf8"));
    assert.equal(parsed.schemaVersion, 2);
    assert.deepEqual(parsed.checks, requiredChecks);
    assert.deepEqual(Object.keys(parsed.durationsMs), requiredChecks);
    assert.deepEqual([...result.stdout.matchAll(/^==> (.+)$/gmu)].map((match) => match[1]), requiredChecks);
    const listed = runScript(localGate, ["--list-checks"], { env: { ...process.env, NODE_BIN: tools.fakeNode } });
    assert.equal(listed.status, 0, listed.stderr);
    assert.deepEqual(listed.stdout.trim().split("\n"), requiredChecks);
    assert.deepEqual((await readFile(tools.dynamicArgs, "utf8")).trim().split("\n"), [
      "services/api/prisma/run-database-dynamic-gate-local.cjs",
      "--execute", "--automatic-only", "--candidate-sha", candidateSha, "--confirm", "LOCAL_PG16_DYNAMIC_GATE"
    ]);
    for (const duration of Object.values(parsed.durationsMs)) {
      assert.equal(Number.isInteger(duration) && duration >= 0, true);
    }
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("cold local release stops at the first failed dependency or CI check", async () => {
  const commands = ["install --frozen-lockfile", "--filter @jiangkong/api exec prisma generate", "test:ci-orchestration"];
  for (const [index, command] of commands.entries()) {
    const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-stop-test-"));
    try {
      const receipt = join(testRoot, "receipt.json");
      const tools = await writeFakeLocalGateTools(testRoot);
      const result = runFakeLocalGate(tools, receipt, { JIANGKONG_TEST_FAIL_PNPM_COMMAND: command });
      assert.equal(result.status, 42, result.stderr);
      assert.deepEqual((await readFile(tools.pnpmCalls, "utf8")).trim().split("\n"), commands.slice(0, index + 1));
      await assert.rejects(readFile(receipt), { code: "ENOENT" });
      await assert.rejects(readFile(tools.dynamicArgs), { code: "ENOENT" });
    } finally {
      await rm(testRoot, { recursive: true, force: true });
    }
  }
});

test("local release gate refuses a non-pnpm-9 host before writing a receipt", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-test-"));
  try {
    const fakeNode = join(testRoot, "node");
    const fakePnpm = join(testRoot, "pnpm");
    const receipt = join(testRoot, "receipt.json");
    await writeExecutable(
      fakeNode,
      "#!/usr/bin/env bash\nif [[ \"$1\" == \"-p\" ]]; then printf '22.24.0\\n'; exit 0; fi\nexit 0\n"
    );
    await writeExecutable(fakePnpm, "#!/usr/bin/env bash\nprintf '10.0.0\\n'\n");

    const result = runScript(localGate, ["--preflight", "--receipt", receipt], {
      env: { ...process.env, NODE_BIN: fakeNode, PNPM_BIN: fakePnpm }
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pnpm 9 is required/u);
    await assert.rejects(readFile(receipt, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("local release preflight accepts an already cached PG16 image on the pinned local Docker socket", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-test-"));
  try {
    const tools = await writeFakeLocalGateTools(testRoot);
    await writeExecutable(
      tools.fakeDocker,
      [
        "#!/usr/bin/env bash",
        "if [[ \"$*\" == \"context inspect --format {{.Endpoints.docker.Host}}\" ]]; then printf 'unix:///var/run/docker.sock\\n'; exit 0; fi",
        "if [[ \"$*\" == \"inspect --type=image postgres:16\" ]]; then exit 0; fi",
        "printf 'No such image: postgres:16\\n' >&2",
        "exit 1"
      ].join("\n")
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "DATABASE_URL" && !key.endsWith("_DATABASE_URL"))
    );
    const result = runScript(localGate, ["--preflight", "--receipt", join(testRoot, "receipt.json")], {
      env: { ...env, NODE_BIN: tools.fakeNode, PNPM_BIN: tools.fakePnpm, DOCKER_BIN: tools.fakeDocker, GIT_BIN: tools.fakeGit }
    });

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Local release preflight passed/u);
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("local release preflight fails closed when the pinned Docker socket lacks PG16", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-gate-test-"));
  try {
    const tools = await writeFakeLocalGateTools(testRoot);
    const calls = join(testRoot, "docker-calls.txt");
    await writeExecutable(
      tools.fakeDocker,
      [
        "#!/usr/bin/env bash",
        `printf '%s\\n' "$*" >> ${JSON.stringify(calls)}`,
        "if [[ \"$*\" == \"context inspect --format {{.Endpoints.docker.Host}}\" ]]; then printf 'unix:///var/run/docker.sock\\n'; exit 0; fi",
        "exit 1"
      ].join("\n")
    );
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([key]) => key !== "DATABASE_URL" && !key.endsWith("_DATABASE_URL"))
    );
    const receipt = join(testRoot, "receipt.json");
    const result = runScript(localGate, ["--preflight", "--receipt", receipt], {
      env: { ...env, NODE_BIN: tools.fakeNode, PNPM_BIN: tools.fakePnpm, DOCKER_BIN: tools.fakeDocker, GIT_BIN: tools.fakeGit }
    });

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /postgres:16 is not cached locally/u);
    assert.doesNotMatch(await readFile(calls, "utf8"), /pull/u);
    await assert.rejects(readFile(receipt, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("Mac deployment dry run refuses a receipt for another candidate without invoking SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, "b".repeat(40));
    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match target SHA/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("Mac deployment dry run refuses an incomplete local release receipt", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha, {
      complete: false
    });
    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release receipt is incomplete/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("Mac deployment dry run refuses a receipt without per-phase durations", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const receipt = JSON.parse(await readFile(inputs.receipt, "utf8"));
    delete receipt.durationsMs;
    await writeFile(inputs.receipt, JSON.stringify(receipt), "utf8");
    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release receipt is incomplete/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("Mac deployment dry run refuses a malformed local release receipt", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    await writeFile(inputs.receipt, "not JSON", "utf8");
    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release receipt is incomplete/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("full Mac deployment requires a manual post-health confirmation window", () => {
  const result = runScript(localDeploy, [
    "--dry-run",
    "--target-sha",
    candidateSha,
    "--receipt",
    "/tmp/receipt.json",
    "--confirm",
    "DEPLOY JGZG PRODUCTION",
    "--confirmation-mode",
    "immediate"
  ]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /full deployments require manual confirmation mode/u);
});

test("direct Mac deployment refuses a confirmation window beyond the server recovery bound", () => {
  const result = runScript(localDeploy, [
    "--dry-run",
    "--target-sha",
    candidateSha,
    "--receipt",
    "/tmp/receipt.json",
    "--confirm",
    "DEPLOY JGZG PRODUCTION",
    "--confirmation-timeout-seconds",
    "3601"
  ]);

  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /between 1 and 3600 seconds/u);
});

test("Mac deployment dry run refuses a target that is no longer origin/main", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const fakeGit = await writeFakeGit(testRoot, { main: "b".repeat(40) });
    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh,
          GIT_BIN: fakeGit
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match origin\/main/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("Mac deployment dry run validates a matching receipt without invoking SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-local-deploy-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const fakeGit = await writeFakeGit(testRoot);

    const result = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          JGZG_DEPLOY_HOST: "example.test",
          JGZG_DEPLOY_USER: "ubuntu",
          JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
          JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
          SSH_BIN: inputs.fakeSsh,
          GIT_BIN: fakeGit
        }
      }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Dry run passed/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch refuses an incorrect production confirmation before invoking GitHub or SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot);
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY SOMETHING ELSE"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /production confirmation must exactly match/u);
    await assert.rejects(readFile(ghLog, "utf8"));
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch refuses a receipt for another candidate before invoking GitHub or SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, "b".repeat(40));
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot);
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match target SHA/u);
    await assert.rejects(readFile(ghLog, "utf8"));
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch refuses a dirty checkout before invoking GitHub or SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot, { dirty: true });
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /local candidate worktree must be clean/u);
    await assert.rejects(readFile(ghLog, "utf8"));
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch refuses a target that is no longer origin/main before invoking GitHub or SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot, { main: "b".repeat(40) });
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /does not match origin\/main/u);
    await assert.rejects(readFile(ghLog, "utf8"));
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch dry run validates a matching request without invoking GitHub or SSH", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot);
    const result = runScript(
      localDispatch,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Dry run passed/u);
    await assert.rejects(readFile(ghLog, "utf8"));
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch sends only the validated receipt summary after local checks pass", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot);
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /GitHub deployment workflow requested/u);
    const args = await readFile(ghLog, "utf8");
    assert.match(args, /^workflow$/mu);
    assert.match(args, /^run$/mu);
    assert.match(args, /^deploy-production\.yml$/mu);
    assert.match(args, /^--ref$/mu);
    assert.match(args, /^main$/mu);
    assert.match(args, new RegExp("^target_sha=" + candidateSha + "$", "mu"));
    assert.match(args, /^production_confirmation=DEPLOY JGZG PRODUCTION$/mu);
    assert.match(args, /release_receipt_json=.*"candidateSha":"a{40}"/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("GitHub dispatch strips receipt fields that are outside the non-sensitive summary", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-github-dispatch-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const receipt = JSON.parse(await readFile(inputs.receipt, "utf8"));
    receipt.localOperatorNote = "do-not-send";
    await writeFile(inputs.receipt, JSON.stringify(receipt), "utf8");
    const { fakeGh, ghLog } = await writeFakeGh(testRoot);
    const fakeGit = await writeFakeGit(testRoot);
    const result = runScript(
      localDispatch,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      {
        env: {
          ...process.env,
          GH_BIN: fakeGh,
          GIT_BIN: fakeGit,
          SSH_BIN: inputs.fakeSsh
        }
      }
    );

    assert.equal(result.status, 0, result.stderr);
    const args = await readFile(ghLog, "utf8");
    assert.doesNotMatch(args, /do-not-send/u);
    await assert.rejects(readFile(inputs.sshLog, "utf8"));
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("both deployment transports send keepalives and never retry a lost SSH session", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-ssh-disconnect-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const fakeGit = await writeFakeGit(testRoot);
    await writeExecutable(inputs.fakeSsh, `#!/usr/bin/env bash
printf 'invocation\\n' >> "$SSH_TEST_LOG.calls"
printf '%s\\n' "$@" > "$SSH_TEST_LOG.args"
cat > "$SSH_TEST_LOG.remote"
exit 255
`);
    const baseEnv = {
      ...process.env, GIT_BIN: fakeGit, SSH_BIN: inputs.fakeSsh,
      JGZG_DEPLOY_HOST: "example.test", JGZG_DEPLOY_USER: "ubuntu",
      JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
      JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
      SSH_TEST_LOG: join(testRoot, "direct")
    };
    const direct = runScript(localDeploy, [
      "--target-sha", candidateSha, "--receipt", inputs.receipt,
      "--confirm", "DEPLOY JGZG PRODUCTION"
    ], { env: baseEnv });
    assert.equal(direct.status, 255, direct.stderr);
    const workflow = await readFile(join(root, ".github/workflows/deploy-production.yml"), "utf8");
    const deployStep = workflow.split("- name: Deploy through the existing server safety chain")[1];
    const run = deployStep.split("        run: |\n")[1].replace(/^ {10}/gmu, "");
    const github = spawnSync("bash", ["-c", run], {
      encoding: "utf8", env: {
        ...baseEnv, PATH: `${testRoot}:${process.env.PATH}`,
        DEPLOY_HOST: "example.test", DEPLOY_SSH_KEY: "fixture-only",
        DEPLOY_KNOWN_HOSTS: "fixture-only", TARGET_SHA: candidateSha,
        DEPLOY_SCOPE: "full", DEPLOY_CONFIRMATION_MODE: "manual",
        DEPLOY_CONFIRMATION_TIMEOUT_SECONDS: "1800",
        BUNDLE_FILENAME: "jiangkong-release-test.tar.gz",
        RUNNER_TEMP: testRoot,
        SSH_TEST_LOG: join(testRoot, "github")
      }
    });
    assert.equal(github.status, 255, github.stderr);
    for (const caller of ["direct", "github"]) {
      const prefix = join(testRoot, caller);
      assert.equal(await readFile(`${prefix}.calls`, "utf8"), "invocation\n");
      const args = await readFile(`${prefix}.args`, "utf8");
      for (const option of ["ServerAliveInterval=15", "ServerAliveCountMax=4", "TCPKeepAlive=yes", "StrictHostKeyChecking=yes"]) {
        assert.ok(args.split("\n").includes(option), `${caller} lacks ${option}`);
      }
      const remote = await readFile(`${prefix}.remote`, "utf8");
      assert.ok(remote.indexOf("flock --nonblock 9") >= 0);
      assert.ok(remote.indexOf("flock --nonblock 9") < remote.indexOf("git fetch origin main"));
      assert.match(remote, /bash \/opt\/jiangkong\/scripts\/ops\/deploy-production-session\.sh/u);
    }
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

async function writeMacTestBundle(
  testRoot,
  filename,
  {
    gitSha = candidateSha,
    platform = "linux",
    arch = "x64",
    prodDepsPruned = true,
    hasPrismaClient = true,
    tamperSidecar = false,
    omitSidecar = false
  } = {}
) {
  const srcRoot = join(testRoot, `bundle-src-${filename}`);
  const relRoot = join(srcRoot, "release");
  await mkdir(relRoot, { recursive: true });
  await writeFile(
    join(relRoot, "release-manifest.json"),
    JSON.stringify({
      schemaVersion: 1,
      gitSha,
      platform,
      arch,
      api: { prodDepsPruned, hasPrismaClient }
    }),
    "utf8"
  );
  const bundlePath = join(testRoot, filename);
  const tarRes = spawnSync("tar", ["-czf", bundlePath, "-C", srcRoot, "release"], { encoding: "utf8" });
  assert.equal(tarRes.status, 0, tarRes.stderr);
  if (!omitSidecar) {
    const digest = tamperSidecar
      ? "0".repeat(64)
      : createHash("sha256").update(await readFile(bundlePath)).digest("hex");
    await writeFile(`${bundlePath}.sha256`, `${digest}  ${filename}\n`, "utf8");
  }
  return bundlePath;
}

test("Mac deployment --bundle validates checksum/manifest, supports --dry-run, and uploads via pinned scp before SSH deploy", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-mac-bundle-test-"));
  try {
    const inputs = await writeDeploymentInputs(testRoot, candidateSha);
    const fakeGit = await writeFakeGit(testRoot);
    const scpLog = join(testRoot, "scp.log");
    const fakeScp = join(testRoot, "scp");
    await writeExecutable(
      fakeScp,
      `#!/usr/bin/env bash\nprintf '%s\\n' "$@" > ${JSON.stringify(scpLog)}\nexit 0\n`
    );

    const validBundle = await writeMacTestBundle(testRoot, "jiangkong-release-valid.tar.gz");
    const tamperedBundle = await writeMacTestBundle(testRoot, "jiangkong-release-tampered.tar.gz", {
      tamperSidecar: true
    });
    const wrongShaBundle = await writeMacTestBundle(testRoot, "jiangkong-release-wrongsha.tar.gz", {
      gitSha: "b".repeat(40)
    });
    const darwinBundle = await writeMacTestBundle(testRoot, "jiangkong-release-darwin.tar.gz", {
      platform: "darwin",
      arch: "arm64"
    });

    const baseEnv = {
      ...process.env,
      JGZG_DEPLOY_HOST: "example.test",
      JGZG_DEPLOY_USER: "ubuntu",
      JGZG_DEPLOY_IDENTITY_FILE: inputs.identityFile,
      JGZG_DEPLOY_KNOWN_HOSTS: inputs.knownHosts,
      SSH_BIN: inputs.fakeSsh,
      SCP_BIN: fakeScp,
      GIT_BIN: fakeGit
    };

    for (const [bundle, expectedErr] of [
      [tamperedBundle, /sha256 mismatch/iu],
      [wrongShaBundle, /gitSha does not match/iu],
      [darwinBundle, /must be linux\/x64/iu]
    ]) {
      const bad = runScript(
        localDeploy,
        [
          "--dry-run",
          "--target-sha",
          candidateSha,
          "--receipt",
          inputs.receipt,
          "--bundle",
          bundle,
          "--confirm",
          "DEPLOY JGZG PRODUCTION"
        ],
        { env: baseEnv }
      );
      assert.notEqual(bad.status, 0);
      assert.match(bad.stderr, expectedErr);
      await assert.rejects(readFile(scpLog, "utf8"));
      await assert.rejects(readFile(inputs.sshLog, "utf8"));
    }

    const dry = runScript(
      localDeploy,
      [
        "--dry-run",
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--bundle",
        validBundle,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      { env: baseEnv }
    );
    assert.equal(dry.status, 0, dry.stderr);
    assert.match(dry.stdout, /Dry run passed.*bundle:/u);
    await assert.rejects(readFile(scpLog, "utf8"));

    const sshArgsLog = join(testRoot, "ssh-args.log");
    const sshRemoteLog = join(testRoot, "ssh-remote.log");
    await writeExecutable(
      inputs.fakeSsh,
      [
        "#!/usr/bin/env bash",
        `printf '%s\\n' "$@" >> ${JSON.stringify(sshArgsLog)}`,
        `if [[ "$*" == *"bash -s"* ]]; then cat > ${JSON.stringify(sshRemoteLog)}; fi`,
        "exit 0"
      ].join("\n")
    );
    const live = runScript(
      localDeploy,
      [
        "--target-sha",
        candidateSha,
        "--receipt",
        inputs.receipt,
        "--bundle",
        validBundle,
        "--confirm",
        "DEPLOY JGZG PRODUCTION"
      ],
      { env: baseEnv }
    );
    assert.equal(live.status, 0, live.stderr);
    const scpArgs = await readFile(scpLog, "utf8");
    assert.match(scpArgs, /StrictHostKeyChecking=yes/u);
    assert.match(scpArgs, /jiangkong-release-valid\.tar\.gz\.sha256/u);
    assert.match(scpArgs, /ubuntu@example\.test:\/srv\/jiangkong\/\.deploy-bundles\//u);
    const remoteScript = await readFile(sshRemoteLog, "utf8");
    assert.match(remoteScript, /deploy-blue-green\.sh --bundle/u);
    assert.match(remoteScript, /RELEASE_BUNDLE_PATH="\$bundle_path"/u);
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("deploy-production-session.sh fails closed without RELEASE_BUNDLE_PATH in production mode and validates bundle sidecars", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-session-bundle-"));
  try {
    const sessionScript = join(root, "scripts/ops/deploy-production-session.sh");
    const sessionRoot = join(testRoot, "sessions");
    const baseEnv = { ...process.env, TARGET_SHA: candidateSha, DEPLOY_SESSION_ROOT: sessionRoot };
    delete baseEnv.REPO_ROOT_OVERRIDE;
    delete baseEnv.RELEASE_BUNDLE_PATH;

    const noBundle = runScript(sessionScript, [], { env: baseEnv });
    assert.notEqual(noBundle.status, 0);
    assert.match(noBundle.stderr, /RELEASE_BUNDLE_PATH is required/u);

    const bundleFile = join(testRoot, "release.tar.gz");
    await writeFile(bundleFile, "bundle-bytes", "utf8");
    const missingSidecar = runScript(sessionScript, [], {
      env: { ...baseEnv, RELEASE_BUNDLE_PATH: bundleFile }
    });
    assert.notEqual(missingSidecar.status, 0);
    assert.match(missingSidecar.stderr, /\.sha256/u);

    const symlinkBundle = join(testRoot, "symlink.tar.gz");
    await symlink(bundleFile, symlinkBundle);
    await writeFile(`${symlinkBundle}.sha256`, `${"0".repeat(64)}  symlink.tar.gz\n`, "utf8");
    const symlinkReject = runScript(sessionScript, [], {
      env: { ...baseEnv, RELEASE_BUNDLE_PATH: symlinkBundle }
    });
    assert.notEqual(symlinkReject.status, 0);
    assert.match(symlinkReject.stderr, /non-symlink/u);
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});

test("deployment status lookup does not create a session or claim a missing result", async () => {
  const testRoot = await mkdtemp(join(tmpdir(), "jiangkong-session-status-"));
  try {
    const sessionScript = join(root, "scripts/ops/deploy-production-session.sh");
    const env = { ...process.env, DEPLOY_SESSION_ROOT: join(testRoot, "missing") };
    for (const id of ["session.missing", "../outside"]) {
      const result = runScript(sessionScript, ["--status", id], { env });
      assert.notEqual(result.status, 0);
    }
    await assert.rejects(readFile(join(testRoot, "missing", "target-sha")), { code: "ENOENT" });
  } finally {
    await rm(testRoot, { recursive: true, force: true });
  }
});
