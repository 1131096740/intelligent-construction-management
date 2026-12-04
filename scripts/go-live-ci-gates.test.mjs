import assert from "node:assert/strict";
import "../.github/task12-install-295/contract-finance/payment-execution-352-permissions.test.cjs";
import "../.github/task12-install-295/contract-finance/pol108-352-export.test.cjs";
import "../.github/task12-install-295/contract-finance/pol115/browser-witness.test.cjs";
import pol113Pol115Shards from "../services/api/prisma/pol113-pol115-shards.cjs";
import { mkdtemp, readFile, readdir, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const localGate = join(root, "scripts", "ops", "run-local-release-gate.sh");

test("331 and 332 workbench run all five issue 430 scenarios with simulated SMS and preserves original workbench proof", async () => {
  const lane = join(root, ".github/task12-install-295/contract-finance/workbench");
  const [entry, launcher, input, sms] = await Promise.all([
    readFile(join(lane, "workbench-entry.cjs"), "utf8"),
    readFile(join(lane, "run-workbench295.sh"), "utf8"),
    readFile(join(lane, "workbench-inputs.cjs"), "utf8"),
    readFile(join(lane, "issue430-approval-sms-ci.cjs"), "utf8")
  ]);
  const { createHash } = await import("node:crypto");
  const digest = createHash("sha256").update(sms).digest("hex");
  assert.match(entry, /await runWorkbench[\s\S]*?if\(paymentRemainder\) await require\('\.\/issue430-approval-sms-ci\.cjs'\)\.runIssue430ApprovalSms\(context,receipt,source\)/u);
  assert.match(entry, /withCombined332UpwardArchive[\s\S]*?receipt\.upwardArchivePredecessor/u);
  assert.match(launcher, /--upward-archive-332\) mode_args=\(--upward-archive-332\); count=332/u);
  assert.match(entry, /receipt\.workbench\?\.tests,9/u);
  assert.match(launcher, /--network none[\s\S]*?issue430-approval-sms-ci\.cjs/u);
  assert.match(launcher, /proof\.issue430\?\.tests!==5\|\|proof\.issue430\?\.externalSends!==0/u);
  assert.ok(input.includes(`'issue430-approval-sms-ci.cjs':'${digest}'`));
  assert.match(sms, /'src\/approval\/issue430-notification\.pg\.spec\.ts'/u);
  assert.match(sms, /'src\/fund-execution\/fund-execution-entry\.http\.pg\.spec\.ts'/u);
  assert.match(sms, /RUN_ISSUE430_SMS: '1'[\s\S]*?APPROVAL_SMS_ENABLED: 'false', SMS_ENABLED: 'false'/u);
  assert.match(sms, /numPassedTests, 5[\s\S]*?assert\.deepEqual\(scenarios, expectedScenarios\)/u);
});

test("local release gate publishes the exact-SHA database and browser checks", () => {
  const result = spawnSync("bash", [localGate, "--list-checks"], {
    cwd: root,
    encoding: "utf8"
  });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /frozen-dependency-install/u);
  assert.match(result.stdout, /prisma-client-generation/u);
  assert.match(result.stdout, /release-manifests/u);
  assert.match(result.stdout, /exact-sha-postgresql-16/u);
  assert.match(result.stdout, /playwright-p0/u);
  assert.match(result.stdout, /playwright-rc06-mock/u);
});

function jobBlock(workflow, jobName) {
  const marker = `  ${jobName}:`;
  const start = workflow.indexOf(marker);
  assert.notEqual(start, -1, `missing workflow job ${jobName}`);
  const remainder = workflow.slice(start + marker.length);
  const nextJob = /^  [a-z0-9_-]+:\s*$/mu.exec(remainder);
  const end = nextJob ? start + marker.length + nextJob.index : workflow.length;
  return workflow.slice(start, end);
}

test("quality typecheck has a bounded compiler-only heap while preserving complete commands", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const quality = jobBlock(workflow, "quality-gates");
  const step = /      - name: Typecheck\n([\s\S]*?)(?=\n      - name:)/u.exec(quality)?.[1];
  assert.ok(step);
  assert.match(step, /        env:\n          NODE_OPTIONS: --max-old-space-size=4096\n/u);
  const commands = step.split("        run: |\n")[1].trim().split("\n").map(line => line.trim());
  assert.deepEqual(commands, ["pnpm typecheck", "pnpm --filter @jiangkong/web-admin typecheck:e2e"]);
  assert.doesNotMatch(jobBlock(workflow, "postgresql16-dynamic-gates"), /max-old-space-size/u);
});

test("API runtime shards reuse isolated transpilation without changing heap, timeout or coverage", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const unit = jobBlock(workflow, "unit-test-gates");
  const step = /      - name: Test API shard\n([\s\S]*?)(?=\n      - name:)/u.exec(unit)?.[1];
  assert.ok(step);
  assert.match(step, /NODE_OPTIONS: --max-old-space-size=4096/u);
  assert.match(step, /pnpm --filter @jiangkong\/api run test --runInBand --config jest\.runtime\.config\.cjs --shard="\$shard\/4"/u);
  assert.ok(unit.includes("runs-on: ${{ startsWith(matrix.target, 'api-') && 'ubuntu-24.04' || 'ubuntu-latest' }}"));
  assert.match(unit, /target: \[api-1, api-2, api-3, api-4, web, shared-domain\]/u);
  assert.doesNotMatch(step, /testTimeout|testNamePattern|passWithNoTests|testPathIgnore/u);
});

test("POL-275 CI prefetch preserves the reviewed lockfile and cleans up on success and drift", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const step = /      - name: Prefetch POL-275 reviewed-base frozen dependencies\n        if: (.+)\n        run: \|\n([\s\S]*?)(?=\n      - name:)/u.exec(workflow);
  assert.ok(step);
  assert.equal(step[1], "${{ matrix.group == 'clearing_reconciliation_pol275' }}");
  const source = step[2].replace(/^          /gmu, "");
  const directory = await mkdtemp(join(tmpdir(), "pol275-prefetch-test-"));
  const bin = join(directory, "bin");
  await mkdir(bin);
  await writeFile(join(bin, "pnpm"), '#!/bin/bash\nset -euo pipefail\ntest "$1" = --dir\ntest "$3" = fetch\ntest "$4" = --ignore-scripts\ncmp "$2/pnpm-lock.yaml" "$EXPECTED_LOCK"\nif [ "$TAMPER_LOCK" = yes ]; then echo drift >> "$2/pnpm-lock.yaml"; fi\n', { mode: 0o755 });
  const legacy = spawnSync("git", ["show", "3cf11b6c46b301856b554598522213f0839ef595:pnpm-lock.yaml"], { cwd: root });
  assert.equal(legacy.status, 0);
  await writeFile(join(directory, "expected-lock.yaml"), legacy.stdout);
  try {
    for (const tamper of ["no", "yes"]) {
      const result = spawnSync("bash", ["-c", source], { cwd: root, encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, RUNNER_TEMP: directory, EXPECTED_LOCK: join(directory, "expected-lock.yaml"), TAMPER_LOCK: tamper } });
      assert.equal(result.status === 0, tamper === "no", result.stderr);
      assert.deepEqual((await readdir(directory)).filter((entry) => entry.startsWith("pol275-reviewed-dependencies.")), []);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("all PostgreSQL runtime installs retain Azure fallback rules and use HTTPS for EC2 archives", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const dynamic = jobBlock(workflow, "postgresql16-dynamic-gates");
  const start = dynamic.indexOf("      - name: Prefer official HTTPS Ubuntu mirrors\n");
  assert.notEqual(start, -1);
  for (const runtime of ["Install seed layout PDF runtime", "Install POL-113/POL-115 browser and document runtimes", "Install contract finance browser and document runtimes", "Install POL-109 browser runtime", "Install employee onboarding browser runtime"]) {
    assert.ok(dynamic.indexOf(`      - name: ${runtime}\n`) > start, `${runtime} must use the prepared mirror list`);
  }
  const end = dynamic.indexOf("\n      - name:", start + 1);
  const block = dynamic.slice(start, end);
  assert.doesNotMatch(block, /^        if:/mu);
  const step = /        run: \|\n          sudo python3 - <<'PY'\n([\s\S]*?)          PY\n/u.exec(block);
  assert.ok(step);
  const directory = await mkdtemp(join(tmpdir(), "ci-apt-mirrors-test-"));
  const mirrors = join(directory, "apt-mirrors.txt");
  const signedSources = "Types: deb\nURIs: mirror+file:/etc/apt/apt-mirrors.txt\nSuites: noble noble-updates noble-security\nSigned-By: /usr/share/keyrings/ubuntu-archive-keyring.gpg\n";
  const source = step[1].replace(/^          /gmu, "").replace("'/etc/apt/apt-mirrors.txt'", JSON.stringify(mirrors))
    .replace("'/etc/apt/sources.list'", JSON.stringify(join(directory, "sources.list")))
    .replace("'/etc/apt/sources.list.d/ubuntu.sources'", JSON.stringify(join(directory, "ubuntu.sources")));
  const azure = "http://azure.archive.ubuntu.com/ubuntu/\tpriority:1\n";
  const archive = "https://archive.ubuntu.com/ubuntu/\tpriority:2\n";
  const security = "https://security.ubuntu.com/ubuntu/\tpriority:3\n";
  const other = "# keep comments\nhttp://azure.archive.ubuntu.com/ubuntu-other/\tpriority:4\nhttps://azure.archive.ubuntu.com/ubuntu/\tpriority:5\n";
  const cases = [
    [azure + archive + security + other, archive + security + other, true],
    [azure + security, security, true],
    [azure + "http://archive.ubuntu.com/ubuntu/\n", null, false],
    [azure + "# https://archive.ubuntu.com/ubuntu/\n", null, false],
    [archive + security + other, archive + security + other, true],
    ["http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:2\n" + other, archive + other, true],
    ["", "", true],
    [null, null, true]
  ];
  try {
    await writeFile(join(directory, "ubuntu.sources"), signedSources);
    for (const [input, expected, success] of cases) {
      await rm(mirrors, { force: true });
      if (input !== null) await writeFile(mirrors, input);
      const result = spawnSync("python3", ["-c", source], { encoding: "utf8" });
      assert.equal(result.status === 0, success, result.stderr);
      if (!success) assert.match(result.stderr, /Missing official HTTPS Ubuntu mirror/u);
      if (input !== null) {
        assert.equal(await readFile(mirrors, "utf8"), success ? expected : input);
        if (success) {
          const repeated = spawnSync("python3", ["-c", source], { encoding: "utf8" });
          assert.equal(repeated.status, 0, repeated.stderr);
          assert.equal(await readFile(mirrors, "utf8"), expected);
        }
      } else assert.deepEqual(await readdir(directory), ["ubuntu.sources"]);
      assert.equal(await readFile(join(directory, "ubuntu.sources"), "utf8"), signedSources);
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("repository restores bounded CI beside the manual deploy workflow", async () => {
  const entries = await readdir(join(root, ".github", "workflows"));

  assert.deepEqual(
    entries.filter((entry) => /\.ya?ml$/u.test(entry)).sort(),
    ["ci.yml", "deploy-production.yml"]
  );

  const deployWorkflow = await readFile(
    join(root, ".github", "workflows", "deploy-production.yml"),
    "utf8"
  );

  assert.match(deployWorkflow, /on:\s*\n\s+workflow_dispatch:/u);
  assert.doesNotMatch(deployWorkflow, /\n\s+(?:push|pull_request):/u);
  assert.match(deployWorkflow, /target_sha:/u);
  assert.match(deployWorkflow, /production_confirmation:/u);
  assert.match(deployWorkflow, /release_receipt_json:/u);
  assert.match(deployWorkflow, /concurrency:\s*\n\s+group: deploy-production/u);
  assert.match(deployWorkflow, /cancel-in-progress: false/u);
  assert.match(deployWorkflow, /queue: max/u);
  assert.match(deployWorkflow, /timeout-minutes: 90/u);
  assert.match(deployWorkflow, /DEPLOY_CONFIRMATION_TIMEOUT_SECONDS/u);
  assert.match(deployWorkflow, /StrictHostKeyChecking=yes/u);
  assert.match(deployWorkflow, /deploy-production-session\.sh/u);

  for (const forbiddenStep of [
    "actions/checkout",
    "actions/setup-node",
    "actions/cache",
    "actions/upload-artifact",
    "pnpm install",
    "pnpm test",
    "run-database-dynamic-gate-local.cjs",
    "playwright install",
    "pnpm --filter @jiangkong/api build",
    "pnpm --filter @jiangkong/web-admin build"
  ]) {
    assert.doesNotMatch(
      deployWorkflow,
      new RegExp(forbiddenStep.replace(/[.*+?^\${}()|[\]\\]/g, "\\$&"), "u")
    );
  }
});

test("manual deployment executes the complete 17-check receipt contract and rejects incomplete requests", async () => {
  const workflow = await readFile(join(root, ".github/workflows/deploy-production.yml"), "utf8");
  const source = /node <<'NODE'\n([\s\S]*?)^\s*NODE$/mu.exec(workflow)?.[1];
  assert.ok(source, "deployment receipt validator must be executable in isolation");
  const localChecks = spawnSync(process.execPath, [join(root, "scripts/ops/local-release-receipt.mjs"), "--checks-json"], { encoding: "utf8" });
  assert.equal(localChecks.status, 0, localChecks.stderr);
  const checks = JSON.parse(localChecks.stdout);
  assert.equal(checks.length, 17);
  const sha = "a".repeat(40);
  const receipt = {
    schemaVersion: 2, status: "passed", candidateSha: sha,
    verifiedAt: "2026-10-07T16:01:44Z", nodeVersion: "20.20.2", pnpmVersion: "9.15.9",
    checks, durationsMs: Object.fromEntries(checks.map((check) => [check, 1]))
  };
  const directory = await mkdtemp(join(tmpdir(), "jiangkong-workflow-receipt-"));
  try {
    const cases = [
      ["complete", receipt, {}, true],
      ["old 15-check receipt", { ...receipt, checks: checks.filter((check) => !["migration-baseline", "pol22-readonly-preflight"].includes(check)) }, {}, false],
      ["wrong SHA", { ...receipt, candidateSha: "b".repeat(40) }, {}, false],
      ["duplicate check", { ...receipt, checks: [...checks.slice(1), checks[1]] }, {}, false],
      ["unexpected check", { ...receipt, checks: [...checks, "extra"] }, {}, false],
      ["wrong main", receipt, { MAIN_REF_JSON: JSON.stringify({ object: { sha: "b".repeat(40) } }) }, false],
      ["branch workflow", receipt, { GITHUB_REF: "refs/heads/candidate" }, false],
      ["missing confirmation", receipt, { PRODUCTION_CONFIRMATION: "" }, false],
      ["immediate full deploy", receipt, { DEPLOY_CONFIRMATION_MODE: "immediate" }, false],
      ["invalid duration", { ...receipt, durationsMs: { ...receipt.durationsMs, "pol22-readonly-preflight": -1 } }, {}, false]
    ];
    for (const check of ["migration-baseline", "pol22-readonly-preflight"]) {
      const durationsMs = { ...receipt.durationsMs };
      delete durationsMs[check];
      cases.push([`missing ${check} duration`, { ...receipt, durationsMs }, {}, false]);
    }
    for (const [name, candidate, overrides, accepted] of cases) {
      const output = join(directory, `${name.replaceAll(" ", "-")}.output`);
      const result = spawnSync(process.execPath, ["-"], {
        input: source, encoding: "utf8",
        env: {
          ...process.env, GITHUB_REF: "refs/heads/main", TARGET_SHA: sha,
          MAIN_REF_JSON: JSON.stringify({ object: { sha } }),
          PRODUCTION_CONFIRMATION: "DEPLOY JGZG PRODUCTION", DEPLOY_SCOPE: "full",
          DEPLOY_CONFIRMATION_MODE: "manual", DEPLOY_CONFIRMATION_TIMEOUT_SECONDS: "1800",
          RELEASE_RECEIPT_JSON: JSON.stringify(candidate), GITHUB_OUTPUT: output,
          GITHUB_STEP_SUMMARY: join(directory, "summary"), ...overrides
        }
      });
      assert.equal(result.status === 0, accepted, `${name}: ${result.stderr}`);
      if (accepted) {
        assert.match(await readFile(output, "utf8"), /target_sha=a{40}/u);
        assert.match(await readFile(join(directory, "summary"), "utf8"), /Fixed checks: 17/u);
      } else {
        await assert.rejects(readFile(output, "utf8"), `${name} must fail before producing a dispatch output`);
      }
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("CI fans out independent static and database gates behind one stable summary", async () => {
  const [workflow, manifestSource] = await Promise.all([
    readFile(join(root, ".github", "workflows", "ci.yml"), "utf8"),
    readFile(
      join(root, "services", "api", "prisma", "database-dynamic-gate-manifest.json"),
      "utf8"
    )
  ]);
  const manifest = JSON.parse(manifestSource);

  assert.match(workflow, /pull_request:\s*\n\s+branches: \[main\]/u);
  assert.match(workflow, /push:\s*\n\s+branches: \[main\]/u);
  assert.match(
    workflow,
    /workflow_dispatch:\s*\n\s+inputs:\s*\n\s+target_sha:\s*\n\s+description: .+\n\s+required: true\s*\n\s+type: string/u
  );
  assert.match(
    workflow,
    /CI_SOURCE_SHA: \$\{\{ github\.event_name == 'pull_request' && github\.event\.pull_request\.head\.sha \|\| github\.event_name == 'workflow_dispatch' && inputs\.target_sha \|\| github\.sha \}\}/u
  );
  assert.match(workflow, /cancel-in-progress: true/u);
  assert.match(workflow, /permissions:\s*\n\s+contents: read/u);

  const quality = jobBlock(workflow, "quality-gates");
  const tests = jobBlock(workflow, "unit-test-gates");
  const build = jobBlock(workflow, "build-manifest-gates");
  const dynamic = jobBlock(workflow, "postgresql16-dynamic-gates");
  assert.ok(dynamic.includes("timeout-minutes: ${{ startsWith(matrix.group, 'operating_projection_pol108') && 90 || matrix.group == 'remaining_dynamic_postgresql16' && 60 || matrix.group == 'pol113_pol115_business_entries' && matrix.shard == 'pol113_pol114' && 45 || matrix.group == 'employee_onboarding' && 30 || 20 }}"));
  for (const group of ["operating_projection_pol108", "operating_projection_pol108_facts", "operating_projection_pol108_impacts"]) {
    assert.ok(dynamic.includes(`          - ${group}\n`));
  }
  const summary = jobBlock(workflow, "release-gates");
  assert.ok(dynamic.includes("          - contract_finance_acceptance\n"));
  assert.doesNotMatch(workflow, /^  task12-install-28[9]:/mu);
  assert.doesNotMatch(workflow, /^  task12-install-290:/mu);

  for (const independentJob of [quality, tests, build, dynamic]) {
    assert.doesNotMatch(independentJob, /\n\s+needs:/u);
    assert.match(independentJob, /CI=true pnpm install --frozen-lockfile/u);
    assert.match(independentJob, /ref: \$\{\{ env\.CI_SOURCE_SHA \}\}/u);
    assert.match(independentJob, /Verify checked-out CI source SHA/u);
    assert.match(independentJob, /git merge-base --is-ancestor "\$CI_SOURCE_SHA" origin\/main/u);
  }

  assert.match(quality, /pnpm test:ci-orchestration/u);
  assert.match(quality, /pnpm check:migration-baseline/u);
  assert.match(quality, /pnpm audit --prod --audit-level high/u);
  assert.match(quality, /pnpm typecheck/u);
  assert.match(quality, /pnpm lint/u);
  assert.match(tests, /target:\s*\[api-1, api-2, api-3, api-4, web, shared-domain\]/u);
  assert.match(tests, /pnpm --filter @jiangkong\/api run test --runInBand --config jest\.runtime\.config\.cjs --shard="\$shard\/4"/u);
  assert.match(tests, /pnpm --filter @jiangkong\/web-admin test/u);
  assert.match(tests, /pnpm --filter @jiangkong\/shared-domain test/u);
  assert.match(build, /pnpm --filter @jiangkong\/web-admin build/u);
  assert.match(build, /pnpm test:business-zeroing-tools/u);
  assert.ok(
    build.indexOf("pnpm --filter @jiangkong/api build") >= 0 &&
      build.indexOf("pnpm --filter @jiangkong/api build") < build.indexOf("pnpm test:business-zeroing-tools")
  );
  assert.match(build, /pnpm inspect:release-manifests/u);

  const configuredGroups = [
    ...dynamic.matchAll(/^\s{10}- ([a-z0-9_]+)$/gmu)
  ].map((match) => match[1]);
  const manualGroups = manifest.coveredGroups.filter(group => group.ciExecution === "manual-only");
  assert.deepEqual(manualGroups.map(group => group.id), ["enterprise_task01_entry", "task426_sealed_project_chain"]);
  assert.equal(manualGroups[0].pendingTests, 1);
  assert.equal(manualGroups[0].testFiles.length, 1);
  assert.equal(manualGroups[0].runner.invocation, "task01_explicit_inputs");
  assert.equal(manualGroups[0].executionStatus, "NOT_EXECUTED");
  const ciGroups = manifest.coveredGroups.filter(group => group.ciExecution !== "manual-only");
  assert.equal(ciGroups.length, 46);
  assert.equal(ciGroups.reduce((n, group) => n + group.testFiles.length, 0), 112);
  assert.equal(ciGroups.reduce((n, group) => n + group.pendingTests, 0), 639);
  assert.doesNotMatch(workflow, /enterprise_task01_entry|run-enterprise-task01-local|--task01-(?:packet|inputs|confirm)/u);
  const remaining = "remaining_dynamic_postgresql16";
  assert.deepEqual(
    [...configuredGroups].sort(),
    ciGroups.filter(group => group.id !== pol113Pol115Shards.POL113_POL115_GROUP && group.id !== remaining)
      .map((group) => group.id).sort()
  );
  const matrixShards = [...dynamic.matchAll(/^ {10}- group: ([a-z0-9_]+)\n {12}shard: ([a-z0-9_]+)$/gmu)]
    .map(([, group, shard]) => [group, shard]);
  assert.deepEqual(matrixShards, [
    [remaining, "core"], [remaining, "ledger"],
    ...Object.keys(pol113Pol115Shards.SHARDS).map(shard => [pol113Pol115Shards.POL113_POL115_GROUP, shard])
  ]);
  assert.match(dynamic, /name: PostgreSQL 16 dynamic gate \(\$\{\{ matrix\.shard && format\('\{0\}\/\{1\}', matrix\.group, matrix\.shard\) \|\| matrix\.group \}\}\)/u);
  assert.match(dynamic, /DYNAMIC_SHARD: \$\{\{ matrix\.shard \}\}[\s\S]*?shard_args=\(--pol113-pol115-shard "\$DYNAMIC_SHARD"\)[\s\S]*?--confirm LOCAL_PG16_DYNAMIC_GATE "\$\{shard_args\[@\]\}"/u);
  assert.match(dynamic, /fail-fast: false/u);
  assert.match(dynamic, /--group "\$DYNAMIC_GROUP"/u);
  assert.match(dynamic, /--candidate-sha "\$candidate_sha"/u);
  assert.match(dynamic, /--confirm LOCAL_PG16_DYNAMIC_GATE/u);
  assert.match(dynamic, /pnpm check:migration-baseline/u);
  assert.match(dynamic, /329\) mode_args=\(--current-320\) ;;\s+330\) mode_args=\(--text-direct-330\) ;;\s+331\) mode_args=\(--payment-remainder-331\) ;;\s+332\) mode_args=\(--upward-archive-332\) ;;/u);
  assert.match(
    dynamic,
    /"\$DYNAMIC_GROUP" == contract_finance_acceptance[^\n]*\n\s+if \(\( \$\{#mode_args\[@\]\} \)\); then\n\s+exec bash \.github\/task12-install-295\/contract-finance\/run\.sh "\$CI_SOURCE_SHA" "\$\{mode_args\[@\]\}" "\$predecessor"\n\s+fi\n\s+exec bash \.github\/task12-install-295\/contract-finance\/run\.sh "\$CI_SOURCE_SHA"/u
  );
  assert.match(
    dynamic,
    /if: \$\{\{ matrix\.group == 'pol113_pol115_business_entries' \}\}[\s\S]*?browser_path="\$RUNNER_TEMP\/pol113-pol115-playwright"[\s\S]*?echo "PLAYWRIGHT_BROWSERS_PATH=\$browser_path" >> "\$GITHUB_ENV"[\s\S]*?PLAYWRIGHT_BROWSERS_PATH="\$browser_path" pnpm --filter @jiangkong\/web-admin exec playwright install --with-deps chromium webkit/u
  );
  assert.match(
    dynamic,
    /if: \$\{\{ matrix\.group == 'pol113_pol115_business_entries' \}\}[\s\S]*?sudo apt-get install --yes --no-install-recommends libreoffice-writer libreoffice-calc[\s\S]*?command -v soffice/u
  );
  assert.match(
    dynamic,
    /if: \$\{\{ matrix\.group == 'project_close_profit_pol109' \}\}[\s\S]*?browser_path="\$RUNNER_TEMP\/pol109-playwright"[\s\S]*?echo "PLAYWRIGHT_BROWSERS_PATH=\$browser_path" >> "\$GITHUB_ENV"[\s\S]*?PLAYWRIGHT_BROWSERS_PATH="\$browser_path" pnpm --filter @jiangkong\/web-admin exec playwright install --with-deps chromium/u
  );
  assert.equal(
    dynamic.match(/libreoffice-writer/gu)?.length,
    3,
    "document runtimes retain their three distinct installation paths"
  );
  assert.match(dynamic, /matrix\.group != 'pol113_pol115_business_entries' && matrix\.group != 'contract_finance_acceptance'[\s\S]*?libreoffice-writer fonts-noto-cjk/u);
  // 354 uses the original complete runners and fails closed for unknown groups.
  assert.match(dynamic, /gate\.matchesBaseline354\(migrationBaseline\)/u);
  assert.match(dynamic, /gate\.commandFor354\(process\.env\.DYNAMIC_GROUP, process\.env\.CI_SOURCE_SHA, process\.env\.DYNAMIC_SHARD\)/u);
  assert.match(dynamic, /354 PostgreSQL gate has no admitted complete runner/u);
  assert.doesNotMatch(dynamic, /synthetic_only|run-task16-synthetic197-ci/u);
  assert.equal(
    dynamic.match(/libreoffice-calc/gu)?.length,
    2,
    "spreadsheet conversion runtime must remain isolated to the entry and contract finance shards"
  );

  assert.match(summary, /name: Release gates/u);
  assert.match(summary, /if: \$\{\{ always\(\) \}\}/u);
  assert.match(
    summary,
    /needs:\s*\[quality-gates, unit-test-gates, build-manifest-gates, postgresql16-dynamic-gates\]/u
  );
  for (const dependency of [
    "quality-gates",
    "unit-test-gates",
    "build-manifest-gates",
    "postgresql16-dynamic-gates"
  ]) {
    assert.match(
      summary,
      new RegExp(`needs\\['${dependency}'\\]\\.result`, "u")
    );
  }
});

test("CI binds PR head, main push and manual target to verified checkouts", async () => {
  const workflow = await readFile(join(root, ".github", "workflows", "ci.yml"), "utf8");
  const source = /^  CI_SOURCE_SHA: (.+)$/mu.exec(workflow)?.[1];
  assert.equal(
    source,
    "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.event_name == 'workflow_dispatch' && inputs.target_sha || github.sha }}",
    "PR must select its head before the push fallback; dispatch must select its explicit target"
  );
  assert.match(workflow, /^  CI_REQUIRE_MAIN_ANCESTOR: \$\{\{ github\.event_name == 'workflow_dispatch' \}\}$/mu);
  for (const name of ["quality-gates", "unit-test-gates", "build-manifest-gates", "postgresql16-dynamic-gates"]) {
    const block = jobBlock(workflow, name);
    assert.equal((block.match(/uses: actions\/checkout@/gu) ?? []).length, 1);
    assert.match(block, /ref: \$\{\{ env\.CI_SOURCE_SHA \}\}\n\s+fetch-depth: 0/u);
    const verify = 'test "$(git rev-parse HEAD)" = "$CI_SOURCE_SHA"';
    assert.ok(block.includes(verify), `${name} must verify the actual checkout`);
    assert.ok(block.indexOf(verify) < block.indexOf("CI=true pnpm install"));
    assert.match(block, /if \[ "\$CI_REQUIRE_MAIN_ANCESTOR" = true \]; then\s+git merge-base --is-ancestor "\$CI_SOURCE_SHA" origin\/main\s+fi/u);
    assert.doesNotMatch(block, /(?:git checkout|git switch|git reset)/u);
  }
});

test("the remaining gate uses both 354 shards and preserves the full historical dispatch", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const dynamic = jobBlock(workflow, "postgresql16-dynamic-gates");
  const [, command] = /      - name: Run exact-SHA PostgreSQL dynamic gate shard\n[\s\S]*?        run: \|\n([\s\S]*?)(?=\n      - name:)/u.exec(dynamic);
  const executable = command.replace(/^ {10}/gmu, "")
    .replaceAll('exec bash "${exact_args[@]}"', 'printf "%s\\n" "${exact_args[@]}"; exit 0');
  const sha = "d".repeat(40);
  const full = [".github/task12-install-295/contract-finance/run-remaining.sh", sha, "--voucher-354"];
  const run = (event, workflowSha, shard) => spawnSync("bash", ["-c", executable], {
    cwd: root, encoding: "utf8",
    env: { ...process.env, GITHUB_EVENT_NAME: event, GITHUB_SHA: workflowSha, CI_SOURCE_SHA: sha,
      DYNAMIC_GROUP: "remaining_dynamic_postgresql16", DYNAMIC_SHARD: shard }
  });
  for (const [event, workflowSha] of [["pull_request", "a".repeat(40)], ["push", sha], ["workflow_dispatch", sha]]) {
    for (const shard of ["core", "ledger"]) {
      const result = run(event, workflowSha, shard);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.trim().split("\n"), [...full, `--shard=${shard}`]);
    }
  }
  const historicalCore = run("workflow_dispatch", "a".repeat(40), "core");
  assert.equal(historicalCore.status, 0, historicalCore.stderr);
  assert.deepEqual(historicalCore.stdout.trim().split("\n"), full);
  const historicalLedger = run("workflow_dispatch", "a".repeat(40), "ledger");
  assert.equal(historicalLedger.status, 0, historicalLedger.stderr);
  assert.match(historicalLedger.stdout, /^Historical target: the core job runs the complete remaining gate\.\s*$/u);
  assert.equal(run("pull_request", "a".repeat(40), "unknown").status, 65);
});


test("the hosted 334 step routes only prepared exact groups and rejects unadmitted original groups", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const dynamic = jobBlock(workflow, "postgresql16-dynamic-gates");
  const step = /      - name: Run exact-SHA PostgreSQL dynamic gate shard\n[\s\S]*?        run: \|\n([\s\S]*?)(?=\n      - name:)/u.exec(dynamic);
  assert.ok(step);
  const source = step[1].replace(/^          /gmu, "");
  const executable = source.replace(/^count=.*$/mu, "count=334").replaceAll('exec bash "${exact_args[@]}"',
    'printf "%s\\n" "${exact_args[@]}"; exit 0');
  const sha = "d".repeat(40);
  for (const [group, shard, status, lane] of [
    ["line_a_real_db", "", 0, "line-a"],
    ["historical_takeover_a28", "", 0, "historical-takeover-a28"],
    ["contract_finance_acceptance", "", 0, "contract-finance"],
    ["remaining_dynamic_postgresql16", "", 0, "remaining"],
    ["payment_execution", "", 0, "payment-execution"],
    ["employee_onboarding", "", 0, "onboarding"],
    ["general_procurement", "", 0, "procurement"],
    ["issue421_signed_settlement_ledger", "", 0, "issue421"],
    ["issue421b_four_ledger", "", 0, "issue421b"],
    ["issue422_archives", "", 0, "issue422"],
    ["issue420_approval_center", "", 0, "issue420"],
    ["issue400_financial_correction_refund", "", 0, "issue400"],
    ["issue405_other_project_payment", "", 0, "issue405"],
    ["issue411_third_company_repayment", "", 0, "issue411"],
    ["issue413_construction_paid", "", 0, "issue413"],
    ["issue414_construction_deduction", "", 0, "issue414"],
    ["issue416_takeover_handover", "", 0, "issue416_handover"],
    ["issue416_his_gap", "", 0, "issue416_his"],
    ["pol113_pol115_business_entries", "pol113_pol114", 0, "named"],
    ["pol113_pol115_business_entries", "pol115_workbench", 65],
    ["pol113_pol115_business_entries", "", 65],
    ["pol113_pol115_business_entries", "unknown", 65],
    ["issue403_actual_purchase_batch", "", 65],
    ["line_a_real_db", "unexpected", 65]
  ]) {
    const result = spawnSync("bash", ["-c", executable], { cwd: root, encoding: "utf8",
      env: { ...process.env, CI_SOURCE_SHA: sha, DYNAMIC_GROUP: group, DYNAMIC_SHARD: shard } });
    assert.equal(result.status, status, result.stderr);
    const plan = ".github/task12-install-295/contract-finance/";
    if (lane === "contract-finance") assert.deepEqual(result.stdout.trim().split("\n"), [
      plan + "run.sh", sha, "--historical-settlement-334", "a187dc73a133114e1cfbbc891a4aec923abe2545"
    ]);
    else if (lane === "named") assert.deepEqual(result.stdout.trim().split("\n"), [
      ".github/task12-install-295/named-pol113-pol114/run-matrix334.sh", sha, shard
    ]);
    else if (lane === "remaining") assert.deepEqual(result.stdout.trim().split("\n"), [plan + "run-remaining.sh", sha, "--historical-settlement-334"]);
    else if (status === 0) assert.deepEqual(result.stdout.trim().split("\n"), [
      plan + "run-contract-adjacent-ci.sh", sha, lane, "--historical-settlement-334"
    ]);
    else assert.match(result.stdout, /334 PostgreSQL gate has no admitted runner/u);
  }
  for (const count of [335, 347, 350, 351]) {
    const repinned = executable.replace(/^count=.*$/mu, `count=${count}`);
    const result = spawnSync("bash", ["-c", `exec () { exit 99; }\n${repinned}`], {
      cwd: root, encoding: "utf8",
      env: { ...process.env, CI_SOURCE_SHA: sha, DYNAMIC_GROUP: "contract_finance_acceptance", DYNAMIC_SHARD: "" }
    });
    assert.equal(result.status, 65, result.stdout + result.stderr);
    assert.match(result.stdout, new RegExp(`${count} PostgreSQL gate has no admitted baseline`, "u"));
  }
});

for (const [count, terminal, checksum] of [
  [346, "20261129015000_expense_public_cash_operating_source", "d2f1419df6337020ad7dc5385b4b52a2997f276656dd3ff90f71d8c62f5c8b9a"],
  [349, "20261129018000_reimbursement_exact_cash_cost_links", "58b3cc0404a85a97dbb484654245d4bd042e5fb2014f32997244b2597cb5110b"],
  [352, "20261129021000_company_history_expense", "8cb43f1ae9a6fb6108280f1ea08df4d2d2edf7c060b39b37dfbeeaff7ae368e5"]
]) {
  test(`the hosted ${count} step routes the complete automatic matrix through isolated wrappers`, async () => {
    const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
    const job = jobBlock(workflow, "postgresql16-dynamic-gates");
    const [, command] = /      - name: Run exact-SHA PostgreSQL dynamic gate shard\n[\s\S]*?        run: \|\n([\s\S]*?)(?=\n      - name:)/u.exec(job);
    const executable = command.replace(/^          /gmu, "")
      .replace(/^count=.*$/mu, `count=${count}`)
      .replaceAll(
        "require('./services/api/prisma/database-dynamic-gate-manifest.json')",
        `({ migrationBaseline: { expectedDirectoryCount: ${count}, ` +
          `terminalMigration: '${terminal}', terminalMigrationChecksum: '${checksum}' } })`
      )
      .replaceAll('exec bash "${exact_args[@]}"', 'printf "%s\\n" "${exact_args[@]}"; exit 0');
    const manifest = JSON.parse(await readFile(join(root, "services/api/prisma/database-dynamic-gate-manifest.json")));
    const sha = "d".repeat(40);
    for (const { id, ciExecution } of manifest.coveredGroups) {
      const shards = id === "pol113_pol115_business_entries" ? ["pol113_pol114", "pol115_workbench"] : [""];
      for (const shard of shards) {
        const result = spawnSync("bash", ["-c", executable], { cwd: root, encoding: "utf8",
          env: { ...process.env, CI_SOURCE_SHA: sha, DYNAMIC_GROUP: id, DYNAMIC_SHARD: shard } });
        const label = shard ? id + "/" + shard : id;
        if (ciExecution === "manual-only" || id === "issue400_funded_correction") {
          assert.equal(result.status, 65, label);
          assert.match(result.stdout, new RegExp(`${count} PostgreSQL gate has no admitted runner`, "u"));
          continue;
        }
        assert.equal(result.status, 0, label + result.stderr);
        const [runner, actualSha, ...args] = result.stdout.trim().split("\n");
        assert.match(runner, /^\.github\/task12-install-295\//u, label);
        assert.equal(actualSha, sha, label);
        if (shard) assert.deepEqual(args, count === 352 ? [shard, "--company-history-352"] : count === 349 ? [shard, "--expense-witness-349"] : [shard], label);
        else assert.ok(args.includes(count === 352 ? "--company-history-352" : `--expense-witness-${count}`), label);
        if ((count === 349 || count === 352) && runner.endsWith("run-contract-adjacent-ci.sh") &&
            args[0].startsWith("issue") && !["issue417", "issue418-operating"].includes(args[0])) {
          assert.match(args[0], new RegExp(`_${count}$`, "u"), label);
        }
      }
    }
  });
}

test("personnel feedback runs after its real PostgreSQL shard with both browsers and original budgets", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const dynamic = jobBlock(workflow, "postgresql16-dynamic-gates");
  const feedback = /      - name: Verify personnel feedback and recovery on desktop and mobile\n        if: (.+)\n        run: (.+)\n/u.exec(dynamic);
  assert.ok(feedback, "personnel feedback must be part of the required dynamic shard");
  assert.equal(feedback[1], "${{ matrix.group == 'employee_onboarding' }}");
  assert.equal(feedback[2], "pnpm --filter @jiangkong/web-admin exec playwright test --config playwright.personnel-feedback.config.ts");
  assert.ok(dynamic.indexOf(feedback[0]) > dynamic.indexOf("      - name: Run exact-SHA PostgreSQL dynamic gate shard\n"));
  assert.match(dynamic, /Install employee onboarding browser runtime[\s\S]*?playwright install --with-deps chromium webkit/u);
  const config = await readFile(join(root, "apps/web-admin/playwright.personnel-feedback.config.ts"), "utf8");
  assert.match(config, /timeout: 30_000/u);
  assert.match(config, /timeout: 120_000/u);
  assert.match(config, /retries: 0/u);
  assert.match(config, /devices\["Desktop Chrome"\]/u);
  assert.match(config, /devices\["iPhone 13"\]/u);
});

test("roster failure timing reports only whitelisted metadata from authenticated traces", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  const step = /      - name: Report sanitized roster failure timing\n        if: (.+)\n        run: \|\n          python3 - <<'PY'\n([\s\S]*?)          PY\n/u.exec(workflow);
  assert.ok(step, "missing failure timing evidence step");
  assert.equal(step[1], "${{ failure() && matrix.group == 'employee_onboarding' }}");
  const source = step[2].replace(/^          /gmu, "");
  const roster = await readFile(join(root, "apps/web-admin/playwright.project-roster-real.config.ts"), "utf8");
  const onboarding = await readFile(join(root, "apps/web-admin/playwright.employee-onboarding.config.ts"), "utf8");
  const rosterOutput = /outputDir: "([^"]+)"/u.exec(roster)?.[1];
  const onboardingOutput = /outputDir: "([^"]+)"/u.exec(onboarding)?.[1];
  assert.ok(rosterOutput && onboardingOutput, "each command must own an explicit output directory");
  assert.notEqual(rosterOutput, onboardingOutput);
  assert.ok(!rosterOutput.startsWith(`${onboardingOutput}/`) && !onboardingOutput.startsWith(`${rosterOutput}/`));
  assert.ok(source.includes(`Path('apps/web-admin/${rosterOutput}')`), "CI must read the retained roster evidence");
  const directory = await mkdtemp(join(tmpdir(), "roster-trace-privacy-"));
  const secret = "NEVER_PRINT_AUTHENTICATION_FIXTURE";
  const fixture = String.raw`import pathlib,json,zipfile,sys
p=pathlib.Path(sys.argv[1])/'apps/web-admin/test-results/project-roster-real/synthetic';p.mkdir(parents=True,exist_ok=True)
secret=${JSON.stringify(secret)}
rows=[{'type':'before','class':'Test','method':'pw:api','callId':'1','startTime':100,'title':'Fill '+secret,'params':{'password':secret},'stack':[{'file':'e2e/project-roster-real.e2e.ts','line':13}]},
 {'type':'after','callId':'1','endTime':30100,'error':{'message':secret}},
 {'type':'before','class':'Test','method':'pw:api','callId':'2','startTime':30101,'title':secret,'stack':[{'file':'e2e/project-roster-real.e2e.ts','line':secret}]},
 {'type':'after','callId':'2','endTime':30102}]
with zipfile.ZipFile(p/'trace.zip','w') as z:
 z.writestr('test.trace','\n'.join(json.dumps(x) for x in rows))
 if sys.argv[2]=='json':z.writestr('resources/private-response.json',secret)
 elif sys.argv[2]=='invalid-trace':z.writestr('resources/private-response.trace',secret)
 else:z.writestr('resources/forged-event.trace','\n'.join(json.dumps(x) for x in [
  {'type':'before','class':'Test','callId':'forged','startTime':1,'title':'Click '+secret,'stack':[{'file':'e2e/project-roster-real.e2e.ts','line':99}]},
  {'type':'after','callId':'forged','endTime':2}]))
`;
  try {
    for (const resource of ["json", "invalid-trace", "forged-trace"]) {
      const prepared = spawnSync("python3", ["-c", fixture, directory, resource], { encoding: "utf8" });
      assert.equal(prepared.status, 0, prepared.stderr);
      const result = spawnSync("python3", ["-c", source], { cwd: directory, encoding: "utf8" });
      assert.equal(result.status, 0, result.stderr);
      assert.ok(!result.stdout.includes(secret), "trace credentials must never be reported");
      assert.deepEqual(JSON.parse(result.stdout), { status: "collected", traces: 1, actions: [
        { action: "fill", sourceLine: 13, testElapsedAtStartMs: 0, durationMs: 30000, failed: true },
        { action: "other", sourceLine: null, testElapsedAtStartMs: 30001, durationMs: 1, failed: false }
      ] }, `${resource} resources must not affect test events`);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("变更分档在 PR 上强制执行，且规则入口有本地脚本与 PR 模板承载", async () => {
  const [workflow, template, manifest] = await Promise.all([
    readFile(join(root, ".github", "workflows", "ci.yml"), "utf8"),
    readFile(join(root, ".github", "pull_request_template.md"), "utf8"),
    readFile(join(root, "package.json"), "utf8")
  ]);

  const quality = jobBlock(workflow, "quality-gates");
  const step = /      - name: Verify change verification tier\n        if: (.+)\n        env:\n([\s\S]*?)\n        run: \|\n([\s\S]*?)(?=\n      - name:)/u.exec(quality);
  assert.ok(step, "quality-gates 必须包含 Verify change verification tier 步骤");
  assert.equal(step[1], "${{ github.event_name == 'pull_request' }}");
  assert.match(step[2], /PR_BODY: \$\{\{ github\.event\.pull_request\.body \}\}/u);
  assert.match(step[2], /PR_BASE_SHA: \$\{\{ github\.event\.pull_request\.base\.sha \}\}/u);
  assert.match(step[3], /node scripts\/verify-verification-tier\.mjs/u);
  assert.match(step[3], /--require-declaration/u, "CI 必须要求显式声明");
  assert.match(step[3], /--base "\$PR_BASE_SHA"/u);

  assert.match(template, /^验证分档: T[123]$/mu, "PR 模板必须承载声明行");
  assert.match(manifest, /"verify:verification-tier:local"/u);
  assert.match(manifest, /scripts\/verify-verification-tier\.test\.mjs/u, "检查器自身的测试必须进入 CI 编排");
});
