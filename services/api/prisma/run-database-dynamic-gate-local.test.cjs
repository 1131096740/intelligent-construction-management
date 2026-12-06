#!/usr/bin/env node
"use strict";

const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { readFileSync, existsSync, statSync } = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const {
  assertExecutionArguments,
  assertLocalDockerEndpoint,
  assertSafeExecutionEnvironment,
  createChildEnvironment,
  executeGate,
  inheritedDatabaseTargetNames,
  loadManifest,
  parseArguments,
  resolveGroupCommand,
  validateManifest
} = require("./run-database-dynamic-gate-local.cjs");
const { deriveMigrationBaseline } = require("./migration-baseline.cjs");
const {
  GROUPS: remainingGroups,
  assertManifestMatchesGroups,
  createRuntimeEnvironment: createRemainingRuntimeEnvironment,
  selectGroups: selectRemainingGroups
} = require("./run-database-dynamic-remaining-local.cjs");
const {
  probePostgresReady,
  psql: runFundPsql
} = require("./verify-fund-execution-v7.cjs");
const {
  waitForLocalTcpReady
} = require("./wait-for-local-tcp-ready.cjs");
const {
  waitForPostgres: waitForContractTemplateScenarioPostgres
} = require("./run-contract-template-scenario-concurrency-local.cjs");
const {
  waitForPostgres: waitForInvoiceLedgerPostgres
} = require("../src/invoice-ledger/run-invoice-ledger-postgresql16-local.cjs");
const {
  waitForPostgres: waitForSettlementDraftPostgres
} = require("./run-settlement-draft-lifecycle-concurrency-local.cjs");
const {
  CURRENT_PROCESS_DYNAMIC_TESTS,
  assertCanonicalMigrationBaseline: assertPol275CanonicalMigrationBaseline,
  assertSafeEnvironment: assertPol275SafeEnvironment,
  inheritedDatabaseTargetNames: inheritedPol275DatabaseTargetNames,
  isExpectedRoleMembershipGuardError,
  legacyJestCli,
  LEGACY_PROCESS_COMPATIBILITY_TESTS,
  REVIEWED_BASE_SHA,
  runtimeEnvironment: createPol275RuntimeEnvironment,
  selectPostgresDiagnostics
} = require("./run-pol275-clearing-reconciliation-local.cjs");

const runnerPath = path.join(
  __dirname,
  "run-database-dynamic-gate-local.cjs"
);

const task01Args = ["--task01-packet", "/private/tmp/packet.json", "--task01-inputs", "/private/tmp/inputs.json",
  "--task01-inputs-sha256", "b".repeat(64), "--task01-artifacts", "/private/tmp/new-task01-artifacts",
  "--task01-confirm", "LOCAL_TASK01_HTTP_PG"];
const task01Execute = ["--execute", "--candidate-sha", "a".repeat(40), "--confirm", "LOCAL_PG16_DYNAMIC_GATE",
  "--group", "enterprise_task01_entry"];

test("task01 operator lists real explicit inputs without execution or inherited target use", () => {
  const result = spawnSync(process.execPath, [runnerPath, "--list", "--group", "enterprise_task01_entry"], {
    encoding: "utf8", env: { PATH: "", NODE_ENV: "test", DATABASE_URL: "postgresql://must-not-use.invalid/db" }
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.executed, false);
  assert.equal(report.coveredTests, 1);
  assert.equal(report.remainingFiles, 0);
  assert.equal(report.remainingTests, 0);
  assert.deepEqual(report.remaining, []);
  assert.equal(report.coveredGroups[0].runner.path, "services/api/prisma/run-enterprise-task01-local.cjs");
  assert.equal(report.coveredGroups[0].runner.invocation, "task01_explicit_inputs");
  assert.doesNotMatch(result.stdout, /must-not-use/u);
});

test("task01 operator rejects missing inputs, wrong confirmation and mixed groups before any executable lookup", () => {
  const wrongConfirm = [...task01Args]; wrongConfirm[wrongConfirm.length - 1] = "yes";
  const wrongSha = [...task01Args]; wrongSha[wrongSha.indexOf("--task01-inputs-sha256") + 1] = "bad";
  for (const [argv, expected] of [
    [task01Execute, /任务01必须提供全部独立输入/u],
    [[...task01Execute, ...wrongConfirm], /LOCAL_TASK01_HTTP_PG/u],
    [[...task01Execute, ...wrongSha], /任务01输入清单SHA256/u],
    [[...task01Execute, ...task01Args, "--group", "payment_execution"], /任务01必须显式单独选择/u]
  ]) {
    const result = spawnSync(process.execPath, [runnerPath, ...argv], { encoding: "utf8", env: { PATH: "", NODE_ENV: "test" } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /ENOENT|spawn|Docker/u);
  }
});

test("task01 inputs cannot be supplied to preview or an existing database group", () => {
  for (const argv of [["--list", ...task01Args],
    ["--execute", "--candidate-sha", "a".repeat(40), "--confirm", "LOCAL_PG16_DYNAMIC_GATE", "--group", "payment_execution", ...task01Args]]) {
    const result = spawnSync(process.execPath, [runnerPath, ...argv], { encoding: "utf8", env: { PATH: "", NODE_ENV: "test" } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /任务01独立参数只能/u);
  }
});

test("task01 rejects default all, unknown and duplicate independent flags without tools", () => {
  for (const [argv, expected] of [
    [["--execute", "--candidate-sha", "a".repeat(40), "--confirm", "LOCAL_PG16_DYNAMIC_GATE"], /任务01必须显式单独选择/u],
    [[...task01Execute, ...task01Args, "--task01-packet", "/private/tmp/again.json"], /任务01独立参数重复/u],
    [[...task01Execute, ...task01Args, "--task01-command", "arbitrary"], /未知参数/u]
  ]) {
    const result = spawnSync(process.execPath, [runnerPath, ...argv], { encoding: "utf8", env: { PATH: "", NODE_ENV: "test" } });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /ENOENT|spawn/u);
  }
});

test("task01 existing dispatcher forwards exactly the four fixed driver inputs", () => {
  const options = parseArguments([...task01Execute, ...task01Args]);
  const manifest = loadManifest();
  assert.doesNotThrow(() => assertExecutionArguments(options, manifest));
  const resolved = resolveGroupCommand(manifest.coveredGroups.find(group => group.id === "enterprise_task01_entry"), options);
  assert.deepEqual(resolved, { command: process.execPath, args: [path.join(__dirname, "run-enterprise-task01-local.cjs"),
    "--packet", "/private/tmp/packet.json", "--inputs", "/private/tmp/inputs.json", "--inputs-sha256", "b".repeat(64),
    "--artifacts", "/private/tmp/new-task01-artifacts"] });
});

test("task01 registration binds reviewed source bodies and cannot substitute an arbitrary helper", () => {
  for (const mutate of [runner => { runner.sourceSha256 = "0".repeat(64); },
    runner => { runner.resourceHelperSha256 = "0".repeat(64); },
    runner => { runner.resourceHelper = "arbitrary.cjs"; },
    runner => { runner.environment = { JG_TASK01_EXECUTION_APPROVED: "injected" }; }]) {
    const manifest = loadManifest();
    mutate(manifest.coveredGroups.find(group => group.id === "enterprise_task01_entry").runner);
    assert.throws(() => validateManifest(manifest), /任务01固定执行源码哈希不匹配|任务01只允许固定operator/u);
  }
});

test("offline task01 validation rejects a one-byte helper comment change before runtime import", t => {
  const fs = require("node:fs"), os = require("node:os");
  const repository = path.resolve(__dirname, "../../..");
  const copy = fs.mkdtempSync(path.join(os.tmpdir(), "jg-task01-fixed-pin-"));
  t.after(() => fs.rmSync(copy, { recursive: true, force: true }));
  const listing = spawnSync("git", ["ls-files", "-z"], { cwd: repository, encoding: "utf8", timeout: 10000 });
  assert.equal(listing.status, 0);
  for (const relative of listing.stdout.split("\0").filter(Boolean)) {
    const source = path.join(repository, relative);
    // The Git index still contains files deleted from an uncommitted candidate.
    if (!fs.lstatSync(source, { throwIfNoEntry: false })) continue;
    const destination = path.join(copy, relative);
    fs.mkdirSync(path.dirname(destination), { recursive: true });
    fs.copyFileSync(source, destination);
  }
  // The candidate terminal migration and newly added runners can be untracked until the final commit.
  const manifestForCopy = loadManifest();
  const terminal = manifestForCopy.migrationBaseline.terminalMigration;
  const terminalPath = path.join("services/api/prisma/migrations", terminal, "migration.sql");
  fs.mkdirSync(path.dirname(path.join(copy, terminalPath)), { recursive: true });
  fs.copyFileSync(path.join(repository, terminalPath), path.join(copy, terminalPath));
  for (const group of manifestForCopy.coveredGroups ?? []) {
    const relRunner = group.runner?.path;
    if (!relRunner) continue;
    const srcRunner = path.join(repository, relRunner);
    const dstRunner = path.join(copy, relRunner);
    if (fs.lstatSync(srcRunner, { throwIfNoEntry: false }) && !fs.lstatSync(dstRunner, { throwIfNoEntry: false })) {
      fs.mkdirSync(path.dirname(dstRunner), { recursive: true });
      fs.copyFileSync(srcRunner, dstRunner);
    }
  }
  const cli = path.join(copy, "services/api/prisma/run-database-dynamic-gate-local.cjs");
  const helper = path.join(copy, "services/api/prisma/enterprise-task01-resources.cjs");
  const run = () => spawnSync(process.execPath, [cli, "--validate-manifest"], {
    cwd: copy, encoding: "utf8", env: { PATH: "", NODE_ENV: "test" }, timeout: 15000
  });
  const positive = run();
  assert.equal(positive.status, 0, positive.stderr);
  const original = fs.readFileSync(helper), changed = Buffer.from(original);
  const offset = original.indexOf(Buffer.from("// Prepared task01")) + 3;
  assert.ok(offset > 2); assert.equal(changed[offset], 80); changed[offset] = 112;
  assert.equal([...original].filter((byte, index) => byte !== changed[index]).length, 1);
  fs.writeFileSync(helper, changed);
  const rejected = run();
  assert.equal(rejected.status, 1); assert.match(rejected.stderr, /任务01固定执行源码哈希不匹配/u);
  // A separate syntax-valid import canary must also lose to the checksum gate.
  // The committed pin is never recomputed for either changed fixture body.
  fs.writeFileSync(helper, Buffer.concat([original, Buffer.from("\nthrow new Error('TASK01_HELPER_MUST_NOT_EXECUTE');\n")]));
  const canary = run();
  assert.equal(canary.status, 1); assert.match(canary.stderr, /任务01固定执行源码哈希不匹配/u);
  assert.doesNotMatch(canary.stdout + canary.stderr, /TASK01_HELPER_MUST_NOT_EXECUTE/u);
});

test("CI classification cannot move an old group out or make the manual operator automatic", () => {
  for (const mutate of [
    manifest => { manifest.coveredGroups[0].ciExecution = "manual-only"; },
    manifest => { manifest.coveredGroups[0].ciExecution = "unknown"; },
    manifest => { manifest.coveredGroups.find(group => group.id === "enterprise_task01_entry").ciExecution = "automatic"; },
    manifest => { delete manifest.coveredGroups.find(group => group.id === "enterprise_task01_entry").ciExecution; },
    manifest => { manifest.coveredGroups.find(group => group.id === "task426_sealed_project_chain").ciExecution = "automatic"; },
    manifest => { manifest.coveredGroups.find(group => group.id === "task426_sealed_project_chain").runner.path = ".github/task12-install-295/contract-finance/run.sh"; }
  ]) {
    const manifest = loadManifest(); mutate(manifest);
    assert.throws(() => validateManifest(manifest), /CI执行分类|任务01必须显式登记manual-only|sealed 必须显式登记manual-only|sealed 只允许固定的本机原生入口/u);
  }
});

test("task398 scenarios dispatch only their exact authorized modes", () => {
  const cases = [["task398_shared_standard", []], ["task398_browser", ["--browser-real"]], ["task398_browser_completion", ["--browser-completion-real"]], ["task407_public_cash_handover", ["--cash-handover-real"]], ["task409_principal_return", ["--principal-return-real"]], ["task410_company_proxy_repayment", ["--company-proxy-repayment-real"]]];
  const manifest = loadManifest();
  for (const [id, flags] of cases) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    assert.deepEqual(resolveGroupCommand(group).args, [path.join(__dirname, "run-task398-shared-standard-local.cjs"), ...flags]);
    assert.throws(() => resolveGroupCommand({ ...group, runner: { ...group.runner, path: "other.cjs" } }), /任务398运行入口不匹配/u);
  }
});

test("the 330 gate dispatches application and finance through the exact isolated candidate", () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  for (const [id, lane] of [["line_a_real_db", "line-a"], ["task398_shared_standard", "task398-standard"]]) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 330 });
    assert.equal(resolved.command, "bash");
    assert.deepEqual(resolved.args.slice(1), [sha, lane, "--text-direct-330"]);
    assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
    assert.throws(() => resolveGroupCommand(group, { migrationCount: 330 }), /完整候选 SHA/u);
  }
});

test("334 routes Line A, A28, finance and Remaining and rejects other groups before tooling", async () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  const original = manifest.coveredGroups.find(group => group.id === "line_a_real_db");
  const historical = manifest.coveredGroups.find(group => group.id === "historical_takeover_a28");
  assert.equal(original.pendingTests, 18);
  const lineAEntry = readFileSync(path.resolve(__dirname, "../../../.github/task12-install-295/contract-finance/line-a-entry.cjs"), "utf8");
  assert.match(lineAEntry, /const tests = paymentRemainder \? 18/u);
  assert.equal(historical.pendingTests, 3);
  for (const [group, lane] of [[original, "line-a"], [historical, "historical-takeover-a28"]]) {
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
    assert.equal(resolved.command, "bash");
    assert.deepEqual(resolved.args.slice(1), [sha, lane, "--historical-settlement-334"]);
    assert.throws(() => resolveGroupCommand(group, { migrationCount: 334 }), /完整候选 SHA/u);
  }
  const finance = manifest.coveredGroups.find(group => group.id === "contract_finance_acceptance");
  const resolved = resolveGroupCommand(finance, { candidateSha: sha, migrationCount: 334 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /contract-finance\/run[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha, "--historical-settlement-334", "a187dc73a133114e1cfbbc891a4aec923abe2545"]);
  const remaining = manifest.coveredGroups.find(group => group.id === "remaining_dynamic_postgresql16");
  const resolvedRemaining = resolveGroupCommand(remaining, { candidateSha: sha, migrationCount: 334 });
  assert.equal(remaining.pendingTests, 180);
  assert.equal(resolvedRemaining.command, "bash");
  assert.match(resolvedRemaining.args[0], /contract-finance\/run-remaining[.]sh$/u);
  assert.deepEqual(resolvedRemaining.args.slice(1), [sha, "--historical-settlement-334"]);
  for (const [id, lane, count] of [["employee_onboarding", "onboarding", 59], ["general_procurement", "procurement", 27],
    ["issue421_signed_settlement_ledger", "issue421", 6],
    ["issue421b_four_ledger", "issue421b", 5],
    ["issue422_archives", "issue422", 4], ["issue420_approval_center", "issue420", 3],
    ["issue400_financial_correction_refund", "issue400", 1], ["issue405_other_project_payment", "issue405", 1],
    ["issue411_third_company_repayment", "issue411", 2],
    ["issue413_construction_paid", "issue413", 2],
    ["issue414_construction_deduction", "issue414", 1],
    ["issue416_takeover_handover", "issue416_handover", 1],
    ["issue416_his_gap", "issue416_his", 3]]) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    assert.equal(group.pendingTests, count);
    assert.deepEqual(resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 }).args.slice(1),
      [sha, lane, "--historical-settlement-334"]);
  }
  const named = manifest.coveredGroups.find(group => group.id === "pol113_pol115_business_entries");
  assert.equal(named.pendingTests, 191);
  const pol113Pol114 = resolveGroupCommand({ ...named, pol113Pol115Shard: "pol113_pol114" }, { candidateSha: sha, migrationCount: 334 });
  assert.match(pol113Pol114.args[0], /named-pol113-pol114\/run-matrix334[.]sh$/u);
  assert.deepEqual(pol113Pol114.args.slice(1), [sha, "pol113_pol114"]);
  for (const shard of [undefined, "pol115_workbench", "unknown"]) {
    assert.throws(() => resolveGroupCommand({ ...named, pol113Pol115Shard: shard }, { candidateSha: sha, migrationCount: 334 }), /未接入/u);
  }
  assert.throws(() => resolveGroupCommand(historical, { candidateSha: sha, migrationCount: 332 }), /A28.*334/u);
  const drift = structuredClone(manifest);
  drift.coveredGroups.find(group => group.id === historical.id).runner.path = original.runner.path;
  assert.throws(() => validateManifest(drift), /A28.*固定/u);

  manifest.migrationBaseline.expectedDirectoryCount = 334;
  const options = parseArguments(["--execute", "--group", "issue403_actual_purchase_batch",
    "--candidate-sha", sha, "--confirm", "LOCAL_PG16_DYNAMIC_GATE"]);
  await assert.rejects(executeGate({ manifest, options, sourceEnv: { PATH: "", NODE_ENV: "test" } }),
    /334 PostgreSQL.*issue403_actual_purchase_batch/u);
});

test("unadmitted forward baselines reject automatic execution before temporary resources", async () => {
  const Module = require("node:module");
  const fixture = new Module(runnerPath, module);
  fixture.filename = runnerPath;
  fixture.paths = Module._nodeModulePaths(path.dirname(runnerPath));
  const load = fixture.require.bind(fixture);
  fixture.require = id => id === "node:fs/promises" ? {
    ...load(id), mkdtemp: () => assert.fail("must reject before creating a temporary resource")
  } : load(id);
  fixture._compile(readFileSync(runnerPath, "utf8").replace(/^#!.*\n/u, ""), runnerPath);

  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(item => item.id === "contract_finance_acceptance");
  const candidateSha = "e".repeat(40);
  const options = parseArguments(["--execute", "--group", group.id,
    "--candidate-sha", candidateSha, "--confirm", "LOCAL_PG16_DYNAMIC_GATE"]);
  for (const count of [335, 347, 350]) {
    manifest.migrationBaseline.expectedDirectoryCount = count;
    const expected = new RegExp(`${count} PostgreSQL 动态基线未准入`, "u");
    await assert.rejects(fixture.exports.executeGate({ manifest, options, sourceEnv: { PATH: "", NODE_ENV: "test" } }), expected);
    assert.throws(() => resolveGroupCommand(group, { candidateSha, migrationCount: count }), expected);
  }
});

test("346 uses the exact isolated runner and rejects an unknown automatic group", () => {
  const manifest = loadManifest();
  const candidateSha = "e".repeat(40);
  const group = manifest.coveredGroups.find(item => item.id === "issue418_operating_dedup");
  const resolved = resolveGroupCommand(group, { candidateSha, migrationCount: 346 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [candidateSha, "issue418-operating", "--expense-witness-346"]);
  assert.throws(() => resolveGroupCommand({ ...group, id: "unknown" }, { candidateSha, migrationCount: 346 }),
    /346 PostgreSQL 动态组未接入/u);
});

test("349 keeps the original reimbursement runner and two registered A01 cases in the same shard", () => {
  const group = loadManifest().coveredGroups.find(item => item.id === "issue404_reimbursement");
  const candidateSha = "e".repeat(40);
  const { args } = resolveGroupCommand(group, { candidateSha, migrationCount: 349 });
  assert.deepEqual(args.slice(1), [candidateSha, "issue404_matrix_349", "--expense-witness-349"]);
  assert.deepEqual(group.testFiles.map(file => file.pendingTests), [3, 2]);
  assert.throws(() => resolveGroupCommand({ ...group, id: "unknown" }, { candidateSha, migrationCount: 349 }),
    /349 PostgreSQL 动态组未接入/u);
});

test("334 routes standalone payment execution without substituting Core Payment", () => {
  const group = loadManifest().coveredGroups.find(item => item.id === "payment_execution");
  assert.equal(group.pendingTests, 2);
  const sha = "e".repeat(40);
  const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha, "payment-execution", "--historical-settlement-334"]);
});

test("334 routes both original Task398 browser groups without combining their evidence", () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  for (const [id, lane] of [["task398_browser", "browser-partial"], ["task398_browser_completion", "browser-completion"]]) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    assert.equal(group.pendingTests, 1);
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
    assert.equal(resolved.command, "bash");
    assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
    assert.deepEqual(resolved.args.slice(1), [sha, lane, "--historical-settlement-334"]);
  }
});

test("334 routes the original Task410 company proxy repayment group on its own", () => {
  const group = loadManifest().coveredGroups.find(item => item.id === "task410_company_proxy_repayment");
  const sha = "e".repeat(40);
  assert.equal(group.pendingTests, 6);
  assert.deepEqual(group.testFiles.map(file => [file.path, file.pendingTests]), [
    ["services/api/src/database/company-proxy-repayment.http.pg.spec.ts", 5],
    ["services/api/src/expense-claim/expense-claim-registered-payment.http.pg.spec.ts", 1],
  ]);
  const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha, "company-proxy", "--historical-settlement-334"]);
});

test("334 routes the original POL275 with the pinned collision source", () => {
  const group = loadManifest().coveredGroups.find(item => item.id === "clearing_reconciliation_pol275");
  const sha = "e".repeat(40);
  assert.equal(group.pendingTests, 11);
  assert.deepEqual(group.testFiles.map(file => file.pendingTests), [10, 1]);
  const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha, "pol275", "--historical-settlement-334",
    "a187dc73a133114e1cfbbc891a4aec923abe2545"]);
});

test("334 routes the original POL109 database, HTTP and browser lane", () => {
  const group = loadManifest().coveredGroups.find(item => item.id === "project_close_profit_pol109");
  assert.equal(group.pendingTests, 4);
  const sha = "e".repeat(40);
  const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha, "pol109", "--historical-settlement-334"]);
});

test("334 routes the three original POL108 shards with their original case counts", () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  for (const [id, lane, count] of [
    ["operating_projection_pol108", "pol108-core", 12],
    ["operating_projection_pol108_facts", "pol108-facts", 1],
    ["operating_projection_pol108_impacts", "pol108-impacts", 1]
  ]) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    assert.equal(group.pendingTests, count);
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
    assert.equal(resolved.command, "bash");
    assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
    assert.deepEqual(resolved.args.slice(1), [sha, lane, "--historical-settlement-334"]);
  }
});

test("334 routes the four original finance adjacent groups with their original case counts", () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  for (const [id, lane, count] of [
    ["fund_execution_v7", "v7", 26], ["invoice_ledger_pol260", "invoice", 10],
    ["necessary_expense_reserve_pol279", "pol279", 4], ["project_fund_dispute_pol280", "pol280", 5]
  ]) {
    const group = manifest.coveredGroups.find(item => item.id === id);
    assert.equal(group.pendingTests, count);
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
    assert.equal(resolved.command, "bash");
    assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
    assert.deepEqual(resolved.args.slice(1), [sha, lane, "--historical-settlement-334"]);
  }
});

test("334 routes the three original project expense groups with their original case counts", () => {
  const manifest = loadManifest();
  const sha = "e".repeat(40);
  for (const operation of ["execution", "finance", "receipt"]) {
    const group = manifest.coveredGroups.find(item => item.id === `project_expense_${operation}`);
    assert.equal(group.pendingTests, 1);
    const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 334 });
    assert.equal(resolved.command, "bash");
    assert.match(resolved.args[0], /run-contract-adjacent-ci[.]sh$/u);
    assert.deepEqual(resolved.args.slice(1), [sha, `expense-${operation}`, "--historical-settlement-334"]);
  }
});

test("public inventory distinguishes CI eligible tests from the explicitly manual operator", () => {
  const result = spawnSync(process.execPath, [runnerPath, "--validate-manifest"], { encoding: "utf8", env: { PATH: "", NODE_ENV: "test" } });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.executed, false);
  assert.deepEqual(report.executionInventory, { ciEligible: { groups: 47, files: 113, tests: 642 }, manualOnly: { groups: 2, files: 2, tests: 2 } });
  assert.equal(report.coveredTests, 644);
});

test("automatic-only lists the complete CI-eligible denominator and defers the manual operator", () => {
  const result = spawnSync(process.execPath, [runnerPath, "--list", "--automatic-only"], {
    encoding: "utf8",
    env: { PATH: "", NODE_ENV: "test", DATABASE_URL: "postgresql://must-not-use.invalid/db" }
  });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  const manifest = loadManifest();
  const automatic = manifest.coveredGroups.filter(group => group.ciExecution !== "manual-only");
  assert.equal(report.executed, false);
  assert.equal(report.executionScope, "automatic-only");
  assert.deepEqual(report.coveredGroups.map(group => group.id), automatic.map(group => group.id));
  assert.deepEqual(report.executionInventory, {
    ciEligible: manifest.executionInventory.ciEligible,
    manualOnly: { groups: 0, files: 0, tests: 0 }
  });
  assert.deepEqual(report.deferredManualOnly, {
    groups: 2, files: 2, tests: 2, groupIds: ["enterprise_task01_entry", "task426_sealed_project_chain"], executionStatus: "NOT_EXECUTED"
  });
  assert.doesNotMatch(result.stdout, /must-not-use/u);
});

test("automatic-only rejects group and operator flags before tools can be called", () => {
  const execute = ["--execute", "--candidate-sha", "a".repeat(40), "--confirm", "LOCAL_PG16_DYNAMIC_GATE"];
  for (const args of [
    [...execute, "--automatic-only", "--group", "payment_execution"],
    [...execute, "--automatic-only", "--group", "enterprise_task01_entry", ...task01Args],
    [...execute, "--automatic-only", ...task01Args],
    ["--list", "--automatic-only", "--group", "payment_execution"]
  ]) {
    const result = spawnSync(process.execPath, [runnerPath, ...args], {
      encoding: "utf8", env: { PATH: "", NODE_ENV: "test" }
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /--automatic-only.*不能.*--group.*任务01/u);
    assert.doesNotMatch(result.stderr, /ENOENT|spawn|Docker/u);
  }
  const manifest = loadManifest();
  assert.doesNotThrow(() =>
    assertExecutionArguments(parseArguments([...execute, "--automatic-only"]), manifest));
});

test("automatic-only execution dispatches every automatic group and reports the manual deferral", async () => {
  // Exercise exact argument validation and dispatch without launching Docker,
  // PostgreSQL, Prisma, or a real runner.
  const Module = require("node:module");
  const fixture = new Module(runnerPath, module);
  fixture.filename = runnerPath;
  fixture.paths = Module._nodeModulePaths(path.dirname(runnerPath));
  const hook = `
module.exports.executeAutomaticFixture = async argv => {
  const dispatched = [];
  const task398Shas = {};
  // Exercise historical aggregate execution separately from the partial 334 admission.
  const actualExecuteGate = executeGate;
  executeGate = (input) => actualExecuteGate({ ...input, manifest: {
    ...input.manifest,
    migrationBaseline: { ...input.manifest.migrationBaseline, expectedDirectoryCount: 332 },
    coveredGroups: input.manifest.coveredGroups.filter(group => group.id !== gate334.historicalTakeoverGroup)
      .map(group => group.id === "line_a_real_db" ? { ...group, pendingTests: 13 } : group)
  } });
  createProbeEnvironment = () => ({});
  assertRepositoryState = async sha => sha;
  resolveLocalDocker = async () => ({ endpoint: "unix:///fixture", imageId: "fixture-only" });
  createChildEnvironment = () => ({});
  runPreflight = async () => {};
  resolveGroupCommand = group => ({ command: "fixture-only", args: [group.id] });
  runCommand = async (_command, args, options) => { dispatched.push(args[0]); if (args[0].startsWith("task398_") || ["task407_public_cash_handover", "task409_principal_return", "task410_company_proxy_repayment"].includes(args[0])) task398Shas[args[0]] = options.env.TASK398_EXPECTED_SHA; };
  return { receipt: await main(argv), dispatched, task398Shas };
};
`;
  fixture._compile(
    "const process = { ...require('node:process'), env: { PATH: '', NODE_ENV: 'test' }, stdout: { write: () => true } };\n" +
      readFileSync(runnerPath, "utf8").replace(/^#!.*\n/u, "") + hook,
    runnerPath
  );
  const candidateSha = "a".repeat(40);
  const { receipt, dispatched, task398Shas } = await fixture.exports.executeAutomaticFixture([
    "--execute", "--automatic-only", "--candidate-sha", candidateSha, "--confirm", "LOCAL_PG16_DYNAMIC_GATE"
  ]);
  const manifest = loadManifest();
  const groupIds = manifest.coveredGroups.filter(group => group.ciExecution !== "manual-only" && group.id !== "historical_takeover_a28").map(group => group.id);
  assert.deepEqual(dispatched, groupIds);
  assert.deepEqual(receipt.groups.map(group => group.id), groupIds);
  assert.equal(receipt.status, "passed");
  assert.equal(receipt.candidateSha, candidateSha);
  assert.deepEqual(task398Shas, { task398_shared_standard: candidateSha, task398_browser: candidateSha, task398_browser_completion: candidateSha, task407_public_cash_handover: candidateSha, task409_principal_return: candidateSha, task410_company_proxy_repayment: candidateSha });
  assert.equal(receipt.executionScope, "automatic-only");
  assert.deepEqual(receipt.executionInventory.ciEligible, { groups: 46, files: 112, tests: 634 });
  assert.equal(receipt.coveredFiles, 112);
  assert.equal(receipt.coveredTests, 634);
  assert.deepEqual(receipt.deferredManualOnly, {
    groups: 2, files: 2, tests: 2, groupIds: ["enterprise_task01_entry", "task426_sealed_project_chain"], executionStatus: "NOT_EXECUTED"
  });
});

test("manual task01 operator cannot run automatically on GitHub Actions", () => {
  const script = `
    const fs = require('node:fs'); const Module = require('node:module'); const path = require('node:path');
    const file = ${JSON.stringify(runnerPath)}; const fixture = new Module(file, module);
    fixture.filename = file; fixture.paths = Module._nodeModulePaths(path.dirname(file));
    fixture._compile(fs.readFileSync(file, 'utf8').replace(/^#!.*\\n/u, '') +
      '\\nresolveGroupCommand = () => { throw new Error("COMMAND_RESOLUTION_REACHED"); };', file);
    fixture.exports.main(${JSON.stringify([...task01Execute, ...task01Args])})
      .catch(error => { process.stderr.write(error.message); process.exitCode = 1; });
  `;
  const result = spawnSync(process.execPath, ["-e", script], {
    encoding: "utf8", env: { PATH: "", NODE_ENV: "test", GITHUB_ACTIONS: "true" }
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /禁止GitHub Actions自动执行/u);
  assert.doesNotMatch(result.stderr, /spawn|ENOENT/u);
});

test("task01 dispatch handles real child stdout without interpreting inherited output as a captured receipt", () => {
  // Existing dispatcher seam, real subprocess/stdio transport. Only command
  // resolution is substituted; no driver/helper import, fake SQL or PG result.
  const hook = `\nresolveGroupCommand = () => ({ command: process.execPath, args: ${JSON.stringify(["-e", 'process.stdout.write("real-child-stdout-not-json\\n")'])} });`;
  const script = `
    const fs = require('node:fs'); const Module = require('node:module'); const path = require('node:path');
    const file = ${JSON.stringify(runnerPath)};
    const fixture = new Module(file, module); fixture.filename = file;
    fixture.paths = Module._nodeModulePaths(path.dirname(file));
    fixture._compile(fs.readFileSync(file, 'utf8').replace(/^#!.*\\n/u, '') + ${JSON.stringify(hook)}, file);
    fixture.exports.main(${JSON.stringify([...task01Execute, ...task01Args])})
      .then(result => process.stdout.write('DISPATCH_RESULT=' + JSON.stringify(result) + '\\n'))
      .catch(error => { process.stderr.write(error.name + ':' + error.message); process.exitCode = 1; });
  `;
  const child = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", env: { PATH: "", NODE_ENV: "test" } });
  assert.equal(child.status, 0, child.stderr);
  assert.match(child.stdout, /real-child-stdout-not-json/u);
  const line = child.stdout.split("\n").find(value => value.startsWith("DISPATCH_RESULT="));
  const result = JSON.parse(line.slice("DISPATCH_RESULT=".length));
  assert.equal(result.fullDynamicGate, false);
  assert.equal(result.driverReceiptPath, "/private/tmp/new-task01-artifacts/task01-receipt.json");
});

test("fund verifier SQL completes without depending on Docker interactive stdin EOF", () => {
  const sql = readFileSync(path.join(__dirname, "migrations/20260814120000_operating_ledger_runtime_write_guard/migration.sql"), "utf8");
  let localFile; let containerFile; let calls = 0;
  const result = runFundPsql("fund-synthetic", sql, (_exe, args, options) => {
    calls += 1;
    if (args.includes("--interactive")) throw new Error("Docker stdin EOF held open after SQL completed");
    assert.equal(options.timeout, 180_000);
    assert.equal(options.input, undefined);
    if (args[0] === "cp") {
      localFile = args[1]; containerFile = args[2].split(":").slice(1).join(":");
      assert.equal(readFileSync(localFile, "utf8"), sql, "execute the exact original migration bytes");
      assert.equal(statSync(localFile).mode & 0o777, 0o600);
      assert.equal(statSync(path.dirname(localFile)).mode & 0o777, 0o700);
      return { status: 0, stdout: "", stderr: "" };
    }
    assert.deepEqual(args.slice(0, 3), ["exec", "fund-synthetic", "psql"]);
    assert.ok(args.includes("ON_ERROR_STOP=1"));
    assert.equal(args[args.indexOf("--file") + 1], containerFile);
    return { status: 0, stdout: "EXACT_SQL_COMPLETED", stderr: "" };
  });
  assert.equal(result.stdout, "EXACT_SQL_COMPLETED");
  assert.equal(calls, 2);
  assert.equal(existsSync(path.dirname(localFile)), false);
});

test("fund verifier preserves SQL failure and removes only its private input", () => {
  let localFile; const failure = new Error("controlled SQL failure");
  assert.throws(() => runFundPsql("fund-synthetic", "SELECT 1;", (_exe, args) => {
    if (args[0] === "cp") { localFile = args[1]; return {}; }
    throw failure;
  }), error => error === failure);
  assert.equal(existsSync(path.dirname(localFile)), false);
});

test("fund verifier fails closed on copy failure without executing SQL", () => {
  let localFile; let calls = 0; const failure = new Error("controlled copy failure");
  assert.throws(() => runFundPsql("fund-synthetic", "SELECT 1;", (_exe, args) => {
    calls += 1; assert.equal(args[0], "cp"); localFile = args[1]; throw failure;
  }), error => error === failure);
  assert.equal(calls, 1);
  assert.equal(existsSync(path.dirname(localFile)), false);
});

test("fund verifier preserves transport timeout instead of counting it as success", () => {
  let localFile; const timeout = Object.assign(new Error("controlled transport timeout"), { code: "ETIMEDOUT" });
  assert.throws(() => runFundPsql("fund-synthetic", "SELECT 1;", (_exe, args) => {
    if (args[0] === "cp") { localFile = args[1]; return {}; }
    throw timeout;
  }), error => error === timeout);
  assert.equal(existsSync(path.dirname(localFile)), false);
});

test("POL113 readiness cannot finish on the bootstrap socket-only server", () => {
  const source = readFileSync(path.join(__dirname, "run-pol113-pol115-entry-local.cjs"), "utf8");
  const readiness = source.match(/`(until pg_isready [^`]+)`/u)?.[1];
  assert.ok(readiness, "POL113 must expose its PostgreSQL readiness command");
  // Model the official image's temporary socket-only server, then final TCP server.
  const result = spawnSync(process.env.BASH_BIN || "bash", ["-c", `
    probes=0
    pg_isready() {
      probes=$((probes + 1))
      case " $* " in
        *" -h 127.0.0.1 "*)
          if [ "$probes" -eq 1 ]; then return 1; fi
          echo FINAL_TCP_READY
          return 0
          ;;
        *) echo BOOTSTRAP_SOCKET_READY; return 0 ;;
      esac
    }
    sleep() { :; }
    ${readiness.replaceAll("${database}", "readiness_fixture")}
  `], { encoding: "utf8", timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /FINAL_TCP_READY/u);
  assert.doesNotMatch(result.stdout, /BOOTSTRAP_SOCKET_READY/u);
});

test("fund execution verifier waits for the final postgres PID 1", () => {
  const bootstrapCalls = [];
  const bootstrapSpawn = (_command, args) => {
    bootstrapCalls.push(args);
    return {
      status: 0,
      stdout: "docker-entrypoint.sh\n"
    };
  };
  assert.equal(probePostgresReady("fund-v7", bootstrapSpawn), false);
  assert.equal(bootstrapCalls.length, 1);
  assert.deepEqual(bootstrapCalls[0].slice(-2), ["cat", "/proc/1/comm"]);

  const finalCalls = [];
  const finalSpawn = (_command, args) => {
    finalCalls.push(args);
    return args.includes("pg_isready")
      ? { status: 0, stdout: "accepting connections\n" }
      : { status: 0, stdout: "postgres\n" };
  };
  assert.equal(probePostgresReady("fund-v7", finalSpawn), true);
  assert.equal(finalCalls.length, 2);
  assert.equal(finalCalls[1].includes("pg_isready"), true);
});

test("POL-115 host-port readiness retries until the published loopback port accepts", async () => {
  let probes = 0;
  let sleeps = 0;

  await waitForLocalTcpReady({
    host: "127.0.0.1",
    port: 54321,
    attempts: 3,
    probe: async () => ++probes === 3,
    sleep: async () => {
      sleeps += 1;
    }
  });

  assert.equal(probes, 3);
  assert.equal(sleeps, 2);
  await assert.rejects(
    waitForLocalTcpReady({
      host: "127.0.0.1",
      port: 54321,
      attempts: 2,
      probe: async () => false,
      sleep: async () => {}
    }),
    /本机端口未就绪/u
  );
  await assert.rejects(
    waitForLocalTcpReady({
      host: "0.0.0.0",
      port: 54321,
      attempts: 1,
      probe: async () => true,
      sleep: async () => {}
    }),
    /127\.0\.0\.1/u
  );
});

test("contract template scenario waits for the published loopback port after container readiness", async () => {
  const dockerCalls = [];
  const hostWaitCalls = [];

  await waitForContractTemplateScenarioPostgres(
    "contract-template-postgres",
    43210,
    async (args) => {
      dockerCalls.push(args);
    },
    async (options) => {
      hostWaitCalls.push(options);
    }
  );

  assert.equal(dockerCalls.length, 1);
  assert.equal(dockerCalls[0].includes("pg_isready"), true);
  assert.deepEqual(hostWaitCalls, [
    { host: "127.0.0.1", port: 43210 }
  ]);
});

test("invoice ledger waits for the published loopback port after container readiness", async () => {
  const dockerCalls = [];
  const hostWaitCalls = [];

  await waitForInvoiceLedgerPostgres(
    "invoice-ledger-postgres",
    43211,
    async (args) => {
      dockerCalls.push(args);
    },
    async (options) => {
      hostWaitCalls.push(options);
    }
  );

  assert.equal(dockerCalls.length, 1);
  assert.equal(dockerCalls[0].includes("pg_isready"), true);
  assert.deepEqual(hostWaitCalls, [
    { host: "127.0.0.1", port: 43211 }
  ]);
});

test("invoice ledger refuses the bootstrap socket-only server before host readiness", async () => {
  const dockerCalls = [];
  let finalServerReady = false;
  await waitForInvoiceLedgerPostgres(
    "invoice-bootstrap-postgres",
    43212,
    async (args) => {
      dockerCalls.push(args);
      const hostIndex = args.indexOf("-h");
      if (hostIndex >= 0 && args[hostIndex + 1] === "127.0.0.1") {
        if (dockerCalls.length === 1) throw new Error("bootstrap has no TCP listener");
        finalServerReady = true;
      }
    },
    async () => assert.equal(finalServerReady, true, "host TCP accept must not hide socket-only initialization")
  );
  assert.equal(dockerCalls.length, 2);
});

test("settlement draft readiness waits beyond the bootstrap socket-only server", async () => {
  const dockerCalls = [];
  let finalServerReady = false;
  await waitForSettlementDraftPostgres("settlement-bootstrap-postgres", async (args) => {
    dockerCalls.push(args);
    const hostIndex = args.indexOf("-h");
    if (hostIndex >= 0 && args[hostIndex + 1] === "127.0.0.1") {
      if (dockerCalls.length === 1) throw new Error("bootstrap has no TCP listener");
      finalServerReady = true;
    }
  });
  assert.equal(finalServerReady, true, "migration must wait for the final TCP server");
  assert.equal(dockerCalls.length, 2);
});

test("manifest preserves source inventory and one separately invoked task01 operator", () => {
  const manifest = loadManifest();
  const result = validateManifest(manifest);
  const baseline = deriveMigrationBaseline(path.join(__dirname, "migrations"));

  assert.deepEqual(result, {
    pendingFiles: 115,
    fullyPendingSuites: 95,
    partiallyPendingSuites: 20,
    pendingTests: 644,
    coveredFiles: 115,
    coveredTests: 644,
    remainingFiles: 0,
    remainingTests: 0,
    migrationCount: baseline.expectedDirectoryCount,
    terminalMigration: baseline.terminalMigration,
    terminalMigrationChecksum: baseline.terminalMigrationChecksum
  });
  assert.equal(manifest.coveredGroups.filter(group => group.ciExecution !== "manual-only").reduce((n, group) => n + group.pendingTests, 0), 642);
  assert.equal(manifest.coveredGroups.find(group => group.id === "enterprise_task01_entry").executionStatus, "NOT_EXECUTED");
});

test("canonical manifest executes all 14 POL-108 PG16 tests across three independent shards", () => {
  const { SHARDS } = require("./pol108-shards.cjs");
  const groups = loadManifest().coveredGroups.filter(group => group.id.startsWith("operating_projection_pol108"));
  assert.equal(groups.length, 3);
  assert.equal(groups.reduce((sum, group) => sum + group.pendingTests, 0), 14);
  for (const [shard, config] of Object.entries(SHARDS)) {
    const id = "operating_projection_pol108" + (shard === "core" ? "" : `_${shard}`);
    const group = groups.find(entry => entry.id === id);
    assert.equal(group.pendingTests, config.titles.length);
    assert.deepEqual(group.testFiles, [{ path: `services/api/${config.file}`, pendingTests: config.titles.length, suiteStatus: "fully_pending" }]);
    assert.equal(group.runner.script, `verify:pol108-operating-projection:${shard}:local`);
  }
});

test("canonical manifest executes the POL-109 project close PG16 and HTTP acceptance", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "project_close_profit_pol109"
  );

  assert.deepEqual(group, {
    id: "project_close_profit_pol109",
    pendingTests: 4,
    testFiles: [
      {
        path: "services/api/src/database/project-close-profit-postgresql.spec.ts",
        pendingTests: 3,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/project-close-profit/project-close-profit.http.pg.spec.ts",
        pendingTests: 1,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "workspaceScript",
      script: "verify:pol109-project-close-profit:local",
      path: "services/api/prisma/run-pol109-project-close-profit-local.cjs"
    },
    state: "executable_local_runner"
  });
});

test("POL-109 runner resolves Playwright from the Web workspace", () => {
  const source = readFileSync(
    path.join(__dirname, "run-pol109-project-close-profit-local.cjs"),
    "utf8"
  );

  assert.match(
    source,
    /require\.resolve\("@playwright\/test\/cli",\s*\{\s*paths:\s*\[path\.join\(root,\s*"apps\/web-admin"\)\]\s*\}\)/u
  );
});

test("POL-109 readiness ignores the Unix-only initialization server until TCP PostgreSQL is ready", async () => {
  const source = readFileSync(path.join(__dirname, "run-pol109-project-close-profit-local.cjs"), "utf8");
  const start = source.indexOf("async function waitForPostgres(");
  const end = source.indexOf("async function waitForApi(", start);
  assert.ok(start >= 0 && end > start);
  const calls = [];
  const command = async (_bin, args) => {
    calls.push(args);
    // PostgreSQL's temporary init server accepts Unix sockets before its final TCP server starts.
    if (args.includes("-h") && calls.length === 1) throw new Error("TCP server still initializing");
    return { stdout: "accepting connections" };
  };
  const wait = new Function("command", "docker", "DATABASE_NAME", "fail", "setTimeout",
    `${source.slice(start, end)}; return waitForPostgres;`)(
    command, "docker", "jiangkong_pol109", (message) => { throw new Error(message); }, (callback) => callback()
  );
  await wait("owned-disposable-container");
  assert.equal(calls.length, 2, "Unix-only readiness must not allow migration to start");
  for (const args of calls) {
    assert.deepEqual(args.slice(0, 3), ["exec", "owned-disposable-container", "pg_isready"]);
    assert.equal(args[args.indexOf("-h") + 1], "127.0.0.1");
  }
});

test("contract-template readiness waits for the same TCP database endpoint used by migration preflight", async () => {
  const calls = [];
  let hostCheck = false;
  await waitForContractTemplateScenarioPostgres("owned-template-container", 15432, async (args, options) => {
    calls.push({ args, options });
    // The temporary init server accepts Unix sockets while final TCP PostgreSQL is still unavailable.
    if (args.includes("-h") && calls.length === 1) throw new Error("TCP database still initializing");
    return { stdout: "accepting connections" };
  }, async (endpoint) => {
    hostCheck = true;
    assert.equal(calls.length, 2, "a Unix-only init server must not release migration preflight");
    assert.deepEqual(endpoint, { host: "127.0.0.1", port: 15432 });
  });
  assert.equal(hostCheck, true);
  assert.equal(calls.length, 2);
  for (const { args, options } of calls) {
    assert.deepEqual(args, ["exec", "owned-template-container", "pg_isready", "-h", "127.0.0.1", "-U", "jiangkong", "-d", "jiangkong_contract_template_scenario_concurrency"]);
    assert.deepEqual(options, { timeoutMs: 15_000 });
  }
});

test("canonical manifest executes all 191 entry tests including the workbench and approval SMS", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "pol113_pol115_business_entries"
  );

  assert.deepEqual(group, {
    id: "pol113_pol115_business_entries",
    pendingTests: 191,
    testFiles: [
      {
        path: "services/api/src/database/base-entry-http-postgres.spec.ts",
        pendingTests: 23,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/database/contract-business-entry-http.spec.ts",
        pendingTests: 8,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/expense-claim/expense-claim-entry.http.pg.spec.ts",
        pendingTests: 61,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/fund-execution/fund-execution-entry.http.pg.spec.ts",
        pendingTests: 2,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/approval/issue430-notification.pg.spec.ts",
        pendingTests: 4,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/spot-procurement/spot-procurement-entry.http.pg.spec.ts",
        pendingTests: 13,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/settlement/settlement-template-workbench.http.pg.spec.ts",
        pendingTests: 9,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/database/draft-hard-deletion.pg.spec.ts",
        pendingTests: 57,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/database/draft-deletion-numbering.pg.spec.ts",
        pendingTests: 2,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/database/approval-v6-independent-http-postgres.spec.ts",
        pendingTests: 9,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/operating-takeover/operating-takeover-entry.http.pg.spec.ts",
        pendingTests: 3,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "node",
      path: "services/api/prisma/run-pol113-pol115-entry-local.cjs"
    },
    state: "executable_local_runner"
  });
});

test("canonical manifest executes all 5 POL-280 PG16 tests", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "project_fund_dispute_pol280"
  );

  assert.deepEqual(group, {
    id: "project_fund_dispute_pol280",
    pendingTests: 5,
    testFiles: [
      {
        path: "services/api/src/database/project-fund-dispute-postgresql.spec.ts",
        pendingTests: 5,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "workspaceScript",
      script: "verify:pol280-project-fund-dispute:local",
      path: "services/api/prisma/run-pol280-project-fund-dispute-local.cjs"
    },
    state: "executable_local_runner"
  });
});

test("canonical manifest executes all 11 POL-275 PG16 tests", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "clearing_reconciliation_pol275"
  );

  assert.deepEqual(group, {
    id: "clearing_reconciliation_pol275",
    pendingTests: 11,
    testFiles: [
      {
        path: "services/api/src/database/clearing-reconciliation-concurrency.spec.ts",
        pendingTests: 10,
        suiteStatus: "fully_pending"
      },
      {
        path: "services/api/src/database/clearing-reconciliation-legacy-compatibility.spec.ts",
        pendingTests: 1,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "workspaceScript",
      script: "verify:pol275-clearing-reconciliation:local",
      path: "services/api/prisma/run-pol275-clearing-reconciliation-local.cjs",
      evidenceEnv: "POL275_CLEARING_RECONCILIATION_EVIDENCE_PATH"
    },
    state: "executable_local_runner"
  });
});

test("POL-275 receipt counts match the canonical manifest", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "clearing_reconciliation_pol275"
  );
  const currentProcessFile = group.testFiles.find(
    (file) => file.path.endsWith("clearing-reconciliation-concurrency.spec.ts")
  );
  const legacyProcessFile = group.testFiles.find(
    (file) => file.path.endsWith("clearing-reconciliation-legacy-compatibility.spec.ts")
  );

  assert.equal(CURRENT_PROCESS_DYNAMIC_TESTS, currentProcessFile.pendingTests);
  assert.equal(LEGACY_PROCESS_COMPATIBILITY_TESTS, legacyProcessFile.pendingTests);
  assert.equal(
    CURRENT_PROCESS_DYNAMIC_TESTS + LEGACY_PROCESS_COMPATIBILITY_TESTS,
    group.pendingTests
  );
});

test("POL-275 runner keeps its frozen migration position while allowing later migrations", () => {
  const pol275Migration = "20260909100000_pol275_clearing_reconciliation_repair";
  const laterMigration = "20260910170000_pol279_necessary_expense_reserve";
  assert.doesNotThrow(() => assertPol275CanonicalMigrationBaseline(
    {
      expectedDirectoryCount: 167,
      terminalMigration: laterMigration
    },
    [
      ...Array.from({ length: 165 }, (_, index) => `migration-${index}`),
      pol275Migration,
      laterMigration
    ]
  ));
  assert.throws(
    () => assertPol275CanonicalMigrationBaseline(
      {
        expectedDirectoryCount: 167,
        terminalMigration: laterMigration
      },
      [
        ...Array.from({ length: 165 }, (_, index) => `migration-${index}`),
        "unexpected-migration",
        laterMigration
      ]
    ),
    /POL-275 第 166 个迁移/u
  );
});

test("POL-275 runner fails closed without confirmation and inherited database targets", () => {
  assert.throws(
    () => assertPol275SafeEnvironment({ NODE_ENV: "test" }),
    /LOCAL_PG16_DYNAMIC_GATE/u
  );
  assert.deepEqual(
    inheritedPol275DatabaseTargetNames({
      DATABASE_URL: "secret-one",
      WAGE_DATABASE_URL: "secret-two",
      PATH: "/usr/bin"
    }),
    ["DATABASE_URL", "WAGE_DATABASE_URL"]
  );
  assert.throws(
    () => assertPol275SafeEnvironment({
      NODE_ENV: "test",
      LOCAL_PG16_DYNAMIC_GATE: "LOCAL_PG16_DYNAMIC_GATE",
      DATABASE_URL: "must-not-be-used"
    }),
    /DATABASE_URL/u
  );
});

test("POL-275 runner preserves rather than repurposes the caller home", () => {
  const environment = createPol275RuntimeEnvironment(
    { HOME: "/caller/home", PATH: "/usr/bin" },
    "/tmp/pol275",
    "postgresql://local/test",
    "local-secret"
  );
  assert.equal(environment.HOME, "/caller/home");
  assert.equal(environment.TMPDIR, "/tmp/pol275");
});

test("POL-275 legacy compatibility binds the reviewed base and its own frozen dependencies", () => {
  assert.equal(REVIEWED_BASE_SHA, "3cf11b6c46b301856b554598522213f0839ef595");
  assert.equal(
    legacyJestCli("/tmp/pol275-reviewed-base"),
    path.join(
      "/tmp/pol275-reviewed-base",
      "services",
      "api",
      "node_modules",
      "jest",
      "bin",
      "jest.js"
    )
  );
  const runnerSource = require("node:fs").readFileSync(
    path.join(__dirname, "run-pol275-clearing-reconciliation-local.cjs"),
    "utf8"
  );
  assert.match(runnerSource, /reviewed_base_frozen_lockfile_offline/u);
  assert.match(runnerSource, /nodeModulesLinkedFromCandidate: false/u);
  assert.doesNotMatch(runnerSource, /await symlink/u);
  assert.doesNotMatch(runnerSource, /NODE_PATH:/u);
});

test("POL-275 role-collision receipt accepts only the exact 42501 membership guard", () => {
  assert.equal(
    isExpectedRoleMembershipGuardError({
      code: "P2010",
      meta: {
        code: "42501",
        message: "ERROR: POL-275 同名技术角色已有成员关系，拒绝迁移且不自动清理"
      }
    }),
    true
  );
  assert.equal(
    isExpectedRoleMembershipGuardError({
      code: "P2010",
      meta: { code: "42601", message: "syntax error" }
    }),
    false
  );
  assert.equal(
    isExpectedRoleMembershipGuardError({
      code: "P2010",
      meta: { code: "42501", message: "unrelated permission denial" }
    }),
    false
  );
});

test("POL-275 runner reports only bounded PostgreSQL error diagnostics", () => {
  assert.equal(
    selectPostgresDiagnostics([
      "LOG: statement: sensitive bulk SQL",
      "ERROR: first migration error",
      "CONTEXT: PL/pgSQL function inline_code_block line 9",
      "STATEMENT: sensitive bulk SQL"
    ].join("\n")),
    "ERROR: first migration error\nCONTEXT: PL/pgSQL function inline_code_block line 9"
  );
});

test("canonical manifest executes all 26 fund execution v7 PG tests", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "fund_execution_v7"
  );

  assert.deepEqual(group, {
    id: "fund_execution_v7",
    pendingTests: 26,
    testFiles: [
      {
        path: "services/api/src/fund-execution/fund-execution-service.pg.spec.ts",
        pendingTests: 26,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "node",
      path: "services/api/prisma/verify-fund-execution-v7.cjs"
    },
    state: "executable_local_runner"
  });
});

test("canonical manifest executes all 10 POL-11B invoice ledger PG tests", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(
    (candidate) => candidate.id === "invoice_ledger_pol260"
  );

  assert.deepEqual(group, {
    id: "invoice_ledger_pol260",
    pendingTests: 10,
    testFiles: [
      {
        path: "services/api/src/invoice-ledger/invoice-ledger.postgres.spec.ts",
        pendingTests: 10,
        suiteStatus: "fully_pending"
      }
    ],
    runner: {
      kind: "node",
      path: "services/api/src/invoice-ledger/run-invoice-ledger-postgresql16-local.cjs"
    },
    state: "executable_local_runner"
  });
});

test("manifest validation fails closed when inventory totals drift", () => {
  const manifest = structuredClone(loadManifest());
  manifest.inventory.coveredTests = 26;

  assert.throws(
    () => validateManifest(manifest),
    /inventory\.coveredTests=26，派生值=644/u
  );
});

test("manifest validation fails closed when any RUN_* gated PG spec is unregistered", () => {
  const manifest = structuredClone(loadManifest());
  const groupIndex = manifest.coveredGroups.findIndex(
    (group) => group.id === "fund_execution_v7"
  );
  assert.notEqual(groupIndex, -1);
  const [removed] = manifest.coveredGroups.splice(groupIndex, 1);
  manifest.inventory.pendingFiles -= removed.testFiles.length;
  manifest.inventory.fullyPendingSuites -= removed.testFiles.filter(
    (file) => file.suiteStatus === "fully_pending"
  ).length;
  manifest.inventory.partiallyPendingSuites -= removed.testFiles.filter(
    (file) => file.suiteStatus === "partial_pending"
  ).length;
  manifest.inventory.pendingTests -= removed.pendingTests;
  manifest.inventory.coveredFiles -= removed.testFiles.length;
  manifest.inventory.coveredTests -= removed.pendingTests;

  assert.throws(
    () => validateManifest(manifest),
    /RUN_\* gated PG spec 未登记：services\/api\/src\/fund-execution\/fund-execution-service\.pg\.spec\.ts/u
  );
});

test("execution arguments require an exact SHA and explicit confirmation", () => {
  const manifest = loadManifest();
  assert.deepEqual(parseArguments([]), {
    mode: "preview",
    candidateSha: undefined,
    confirmation: undefined,
    groups: []
  });
  const options = parseArguments([
    "--execute",
    "--candidate-sha",
    "a".repeat(40),
    "--group",
    "payment_execution",
    "--confirm",
    "LOCAL_PG16_DYNAMIC_GATE"
  ]);
  assert.deepEqual(options.groups, ["payment_execution"]);
  assert.doesNotThrow(() => assertExecutionArguments(options, manifest));
  assert.throws(
    () => assertExecutionArguments({ ...options, candidateSha: "abc" }, manifest),
    /完整 40 位/u
  );
  assert.throws(
    () => assertExecutionArguments({ ...options, confirmation: "yes" }, manifest),
    /LOCAL_PG16_DYNAMIC_GATE/u
  );
});

test("list mode exposes only the requested database group and stays read-only", () => {
  const result = spawnSync(
    process.execPath,
    [runnerPath, "--list", "--group", "payment_execution"],
    {
      cwd: path.resolve(__dirname, "../../.."),
      encoding: "utf8",
      env: {
        PATH: "",
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://preview-must-not-use.example/prod",
        DOCKER_HOST: "tcp://preview-must-not-use.example:2376"
      }
    }
  );

  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.deepEqual(
    payload.coveredGroups.map((group) => group.id),
    ["payment_execution"]
  );
  assert.equal(payload.coveredTests, 2);
  assert.equal(payload.coveredFiles, 1);
  assert.doesNotMatch(result.stdout, /preview-must-not-use/u);
});

test("group selection rejects unknown and duplicate database groups", () => {
  for (const args of [
    ["--list", "--group", "missing_group"],
    [
      "--list",
      "--group",
      "payment_execution",
      "--group",
      "payment_execution"
    ]
  ]) {
    const result = spawnSync(process.execPath, [runnerPath, ...args], {
      cwd: path.resolve(__dirname, "../../.."),
      encoding: "utf8"
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /数据库组/u);
  }
});

test("remaining runner can isolate one exact database subgroup", () => {
  assert.doesNotThrow(() => assertManifestMatchesGroups());
  assert.deepEqual(
    selectRemainingGroups(["--group", "generic_database_constraints"]).map(
      (group) => group.id
    ),
    ["generic_database_constraints"]
  );
  assert.equal(selectRemainingGroups([]).length, remainingGroups.length);
});

test("wage subgroup upgrades from the immediately preceding migration baseline", () => {
  const group = remainingGroups.find(({ id }) => id === "wage_statement");
  assert.ok(group);
  assert.equal(group.pendingTests, 24);
  assert.equal(group.preTerminalMigrationFixture, "terminal_migration");
  assert.equal(group.requiresOperatingLedgerWriteSecret, true);
});

test("historical wage subgroup derives the service baseline SHA without inheriting caller commit metadata", () => {
  const group = remainingGroups.find(({ id }) => id === "historical_wage_takeover");
  assert.ok(group);

  const environment = createRemainingRuntimeEnvironment(
    {
      PATH: "/usr/bin",
      DATABASE_DYNAMIC_GATE_CANDIDATE_SHA: "a".repeat(40),
      BUILD_COMMIT_SHA: "b".repeat(40),
      GIT_COMMIT_SHA: "c".repeat(40)
    },
    "/tmp/dynamic-gate",
    "postgresql://jiangkong:jiangkong@127.0.0.1:5432/jiangkong_historical_wage_takeover_dynamic_test",
    group
  );

  assert.equal(environment.GIT_COMMIT_SHA, "a".repeat(40));
  assert.equal(environment.BUILD_COMMIT_SHA, undefined);
});

test("historical financial subgroup derives the service baseline SHA without inheriting caller commit metadata", () => {
  const group = remainingGroups.find(({ id }) => id === "historical_financial_takeover");
  assert.ok(group);

  const environment = createRemainingRuntimeEnvironment(
    {
      PATH: "/usr/bin",
      DATABASE_DYNAMIC_GATE_CANDIDATE_SHA: "a".repeat(40),
      BUILD_COMMIT_SHA: "b".repeat(40),
      GIT_COMMIT_SHA: "c".repeat(40)
    },
    "/tmp/dynamic-gate",
    "postgresql://jiangkong:jiangkong@127.0.0.1:5432/jiangkong_historical_financial_takeover_dynamic_test",
    group
  );

  assert.equal(environment.GIT_COMMIT_SHA, "a".repeat(40));
  assert.equal(environment.BUILD_COMMIT_SHA, undefined);
});

test("remaining runner rejects unknown, duplicate or malformed subgroup arguments", () => {
  for (const args of [
    ["--group", "missing_group"],
    ["--group", "generic_database_constraints", "--group", "generic_database_constraints"],
    ["--unknown", "generic_database_constraints"]
  ]) {
    assert.throws(() => selectRemainingGroups(args), /子组/u);
  }
});

test("execution rejects inherited database targets without printing values", () => {
  const environment = {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://must-not-appear.example/prod",
    CONTRACT_DATABASE_URL: "postgresql://also-must-not-appear.example/prod"
  };

  assert.deepEqual(inheritedDatabaseTargetNames(environment), [
    "CONTRACT_DATABASE_URL",
    "DATABASE_URL"
  ]);
  assert.throws(
    () => assertSafeExecutionEnvironment(environment),
    (error) => {
      assert.match(error.message, /CONTRACT_DATABASE_URL, DATABASE_URL/u);
      assert.doesNotMatch(error.message, /must-not-appear/u);
      return true;
    }
  );
});

test("execution accepts only local Docker sockets and never production mode", () => {
  assert.equal(
    assertLocalDockerEndpoint('"unix:///var/run/docker.sock"'),
    "unix:///var/run/docker.sock"
  );
  assert.equal(
    assertLocalDockerEndpoint("npipe:////./pipe/docker_engine"),
    "npipe:////./pipe/docker_engine"
  );
  assert.throws(
    () => assertLocalDockerEndpoint("tcp://docker.example.com:2376"),
    /拒绝远程/u
  );
  assert.throws(
    () => assertSafeExecutionEnvironment({ NODE_ENV: "production" }),
    /禁止/u
  );
});

test("child runner environment is allowlisted and cannot inherit secrets or DB URLs", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      XDG_CACHE_HOME: "/tmp/local-cache",
      DATABASE_URL: "postgresql://must-not-leak",
      CONTRACT_DATABASE_URL: "postgresql://must-not-leak",
      NODE_OPTIONS: "--require must-not-leak",
      POSTGRES_PASSWORD: "must-not-leak",
      DOCKER_CONTEXT: "must-not-leak",
      LANG: "C",
      LC_ALL: "C"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.deepEqual(child, {
    PATH: "/usr/bin",
    HOME: "/tmp/local-home",
    TMPDIR: "/tmp/dynamic-gate",
    LANG: "C.UTF-8",
    NODE_ENV: "test",
    CI: "true",
    DOCKER_HOST: "unix:///var/run/docker.sock",
    COREPACK_HOME: "/tmp/local-cache/node/corepack"
  });
});

test("child runner preserves explicitly configured task-local Prisma engines", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      PRISMA_QUERY_ENGINE_LIBRARY: "/tmp/dynamic-gate/libquery-engine",
      PRISMA_SCHEMA_ENGINE_BINARY: "/tmp/dynamic-gate/schema-engine"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.equal(
    child.PRISMA_QUERY_ENGINE_LIBRARY,
    "/tmp/dynamic-gate/libquery-engine"
  );
  assert.equal(
    child.PRISMA_SCHEMA_ENGINE_BINARY,
    "/tmp/dynamic-gate/schema-engine"
  );
});

test("child runner preserves the explicitly configured pnpm binary", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      PNPM_BIN: "/tmp/task-tools/pnpm"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.equal(child.PNPM_BIN, "/tmp/task-tools/pnpm");
});

test("child runner preserves only an absolute Playwright browser cache path", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      PLAYWRIGHT_BROWSERS_PATH: "/tmp/task-playwright"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.equal(child.PLAYWRIGHT_BROWSERS_PATH, "/tmp/task-playwright");
  assert.throws(
    () => createChildEnvironment(
      {
        PATH: "/usr/bin",
        HOME: "/tmp/local-home",
        PLAYWRIGHT_BROWSERS_PATH: "relative/playwright"
      },
      "/tmp/dynamic-gate",
      "unix:///var/run/docker.sock"
    ),
    /PLAYWRIGHT_BROWSERS_PATH.*绝对路径/u
  );
});

test("child runner forwards only an absolute Fontconfig file to its subprocess", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      FONTCONFIG_FILE: "/tmp/local-fonts/fonts.conf",
      FONTCONFIG_PATH: "/tmp/must-not-inherit",
      DOC_CONVERTER_COMMAND: "/tmp/must-not-inherit",
      DATABASE_URL: "postgresql://must-not-leak",
      NODE_OPTIONS: "--require must-not-leak"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );
  assert.equal(child.FONTCONFIG_FILE, "/tmp/local-fonts/fonts.conf");
  const probe = spawnSync(process.execPath, ["-e", `
    process.stdout.write(JSON.stringify(Object.fromEntries(
      ["FONTCONFIG_FILE", "FONTCONFIG_PATH", "DOC_CONVERTER_COMMAND", "DATABASE_URL", "NODE_OPTIONS"]
        .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])
    )));
  `], { env: child, encoding: "utf8" });
  assert.equal(probe.status, 0, probe.stderr);
  assert.deepEqual(JSON.parse(probe.stdout), { FONTCONFIG_FILE: "/tmp/local-fonts/fonts.conf" });
  for (const value of ["relative/fonts.conf", "https://example.com/fonts.conf"]) {
    assert.throws(
      () => createChildEnvironment({ FONTCONFIG_FILE: value }, "/tmp/dynamic-gate", "unix:///var/run/docker.sock"),
      /FONTCONFIG_FILE.*绝对路径/u
    );
  }
});

test("preserves an explicitly configured Corepack cache location", () => {
  const child = createChildEnvironment(
    {
      PATH: "/usr/bin",
      HOME: "/tmp/local-home",
      COREPACK_HOME: "/opt/corepack-cache"
    },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.equal(child.COREPACK_HOME, "/opt/corepack-cache");
});

test("derives the Corepack cache from the child HOME when XDG is absent", () => {
  const child = createChildEnvironment(
    { PATH: "/usr/bin", HOME: "/tmp/local-home" },
    "/tmp/dynamic-gate",
    "unix:///var/run/docker.sock"
  );

  assert.equal(child.COREPACK_HOME, "/tmp/local-home/.cache/node/corepack");
});

test("default and list modes stay read-only even with no executable PATH", () => {
  for (const args of [[], ["--list"], ["--validate-manifest"]]) {
    const result = spawnSync(process.execPath, [runnerPath, ...args], {
      cwd: path.resolve(__dirname, "../../.."),
      encoding: "utf8",
      env: {
        PATH: "",
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://preview-must-not-use.example/prod",
        DOCKER_HOST: "tcp://preview-must-not-use.example:2376"
      }
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /"executed": false/u);
    assert.doesNotMatch(result.stdout, /preview-must-not-use/u);
  }
});

async function artifactLifecycleFixture(shouldFail, groupId = "artifact-fixture", failPreparation = false, shard) {
  // Exercise the real executeGate/finally filesystem lifecycle. Infrastructure
  // callbacks are substituted; this fixture does not execute a business/PG gate.
  const Module = require('node:module');
  const fixtureModule = new Module(runnerPath, module);
  fixtureModule.filename = runnerPath;
  fixtureModule.paths = Module._nodeModulePaths(path.dirname(runnerPath));
  const hook = `
module.exports.artifactLifecycleFixture = async (shouldFail, groupId, failPreparation, shard) => {
  let preparations = 0;
  let childEnvironment;
  let childArgs;
  let receipt;
  let directory;
  assertExecutionArguments = () => {};
  assertSafeExecutionEnvironment = () => {};
  const group = shard ? loadManifest().coveredGroups.find(entry => entry.id === groupId) : { id: groupId, pendingTests: 1, runner: {} };
  selectCoveredGroups = () => [group];
  if (!shard) selectedCoverage = () => ({ coveredFiles: 1, coveredTests: 1 });
  createProbeEnvironment = () => ({});
  assertRepositoryState = async () => 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  resolveLocalDocker = async () => ({ endpoint: 'unix:///fixture', imageId: 'fixture-only' });
  createChildEnvironment = (_source, temporaryRoot) => { directory = temporaryRoot; return { TMPDIR: temporaryRoot }; };
  runPreflight = async env => {
    if (env.POL113_POL115_PREPARED_SHA !== undefined) throw new Error('prepared before preflight');
    preparations += 1;
    if (failPreparation) throw new Error('controlled preflight failure');
  };
  if (!shard) resolveGroupCommand = () => ({ command: 'fixture', args: [] });
  runCommand = async (_command, _args, options) => {
    childArgs = _args;
    childEnvironment = options.env;
    await require('node:fs/promises').mkdir(path.join(directory, 'browser-failure'));
    await require('node:fs/promises').writeFile(path.join(directory, 'browser-failure', 'trace.zip'), 'synthetic-private-trace');
    if (shouldFail) throw new Error('controlled browser failure');
  };
  let failure;
  try {
    receipt = await executeGate({ manifest: { id: 'filesystem-lifecycle-fixture', executionPolicy: { confirmation: 'fixture' },
      migrationBaseline: { containerImage: 'fixture', expectedDirectoryCount: 0 }, inventory: { remainingTests: 0, remainingFiles: 0 } },
      options: shard ? { groups: [groupId], pol113Pol115Shard: shard } : {} });
  } catch (error) { failure = error; }
  return { directory, failure, preparations, childEnvironment, childArgs, receipt };
};`;
  fixtureModule._compile("const process = { ...require('node:process'), stdout: { write: () => true }, stderr: { write: () => true } };\n" + readFileSync(runnerPath, 'utf8').replace(/^#!.*\n/u, '') + hook, runnerPath);
  return fixtureModule.exports.artifactLifecycleFixture(shouldFail, groupId, failPreparation, shard);
}

test('failed dynamic gate preserves its private browser trace instead of deleting evidence', async () => {
  const { readFile, rm, stat } = require('node:fs/promises');
  const result = await artifactLifecycleFixture(true);
  try {
    assert.match(result.failure?.message ?? '', /controlled browser failure/u);
    assert.equal(await readFile(path.join(result.directory, 'browser-failure', 'trace.zip'), 'utf8'), 'synthetic-private-trace');
    assert.equal((await stat(result.directory)).mode & 0o777, 0o700);
  } finally { await rm(result.directory, { recursive: true, force: true }); }
});

test('successful dynamic gate still removes its own temporary directory', async () => {
  const { rm, stat } = require('node:fs/promises');
  const result = await artifactLifecycleFixture(false);
  try {
    assert.equal(result.failure, undefined);
    await assert.rejects(stat(result.directory), { code: 'ENOENT' });
  } finally { await rm(result.directory, { recursive: true, force: true }); }
});

test("POL113-POL115 preparation is issued only after the selected gate preflight succeeds", async () => {
  const group = "pol113_pol115_business_entries";
  const passed = await artifactLifecycleFixture(false, group);
  assert.equal(passed.preparations, 1);
  assert.equal(passed.childEnvironment.POL113_POL115_PREPARED_SHA, "a".repeat(40));
  const unrelated = await artifactLifecycleFixture(false);
  assert.equal(unrelated.childEnvironment.POL113_POL115_PREPARED_SHA, undefined);
  const failed = await artifactLifecycleFixture(false, group, true);
  try {
    assert.match(failed.failure.message, /controlled preflight failure/u);
    assert.equal(failed.childEnvironment, undefined);
  } finally {
    await require("node:fs/promises").rm(failed.directory, { recursive: true, force: true });
  }
  const inherited = createChildEnvironment({ POL113_POL115_PREPARED_SHA: "a".repeat(40) }, "/tmp/fixture", "unix:///fixture");
  assert.equal(inherited.POL113_POL115_PREPARED_SHA, undefined);
});

test("POL113-POL115 exact gate emits a distinct shard receipt only after that shard returns", async () => {
  for (const [shard, files, tests] of [["pol113_pol114", 2, 31], ["pol115_workbench", 9, 160]]) {
    const result = await artifactLifecycleFixture(false, "pol113_pol115_business_entries", false, shard);
    assert.equal(result.failure, undefined);
    assert.equal(result.receipt.candidateSha, "a".repeat(40));
    assert.equal(result.receipt.status, "passed");
    assert.equal(result.receipt.coveredFiles, files);
    assert.equal(result.receipt.coveredTests, tests);
    assert.equal(result.receipt.groups[0].shard, shard);
    assert.deepEqual(result.childArgs.slice(1), ["--shard", shard]);
    assert.ok(path.basename(result.directory).startsWith("jiangkong-database-dynamic-gate-" + shard + "-"));
  }
});

test("POL113-POL115 runners preserve all five test batches with and without prepared sources", async () => {
  const { createRequire } = require("node:module");
  const { runInNewContext } = require("node:vm");
  const { BATCH_FILES } = require("./pol113-pol115-shards.cjs");
  const containerId = "a".repeat(64);
  const sha = "b".repeat(40);
  const profiles = [
    ["run-pol113-http-local.cjs", [["src/database/base-entry-http-postgres.spec.ts"]]],
    ["run-pol115-entry-local.cjs", [[
      "src/operating-takeover/operating-takeover-entry.http.pg.spec.ts",
      "src/database/approval-v6-independent-http-postgres.spec.ts",
      "src/expense-claim/expense-claim-entry.http.pg.spec.ts",
      "src/fund-execution/fund-execution-entry.http.pg.spec.ts",
      "src/approval/issue430-notification.pg.spec.ts",
      "src/database/draft-hard-deletion.pg.spec.ts",
      "src/database/draft-deletion-numbering.pg.spec.ts"
    ]]],
    ["run-pol113-pol115-entry-local.cjs", [
      ["src/database/contract-business-entry-http.spec.ts"],
      ["src/spot-procurement/spot-procurement-entry.http.pg.spec.ts"],
      ["src/settlement/settlement-template-workbench.http.pg.spec.ts"]
    ]]
  ];
  assert.deepEqual(profiles.map(([, batches]) => batches), [
    [BATCH_FILES.pol113], [BATCH_FILES.pol115], [BATCH_FILES.pol114, BATCH_FILES.spot, BATCH_FILES.workbench]
  ]);
  for (const [prepared, shard] of [[false], [true], [true, "pol113_pol114"], [true, "pol115_workbench"],
    [false, "pol113_pol114"], [true, "unknown"]]) {
    for (const [name, defaultBatches] of shard ? profiles.slice(2) : profiles) {
      const filename = path.join(__dirname, name);
      const load = createRequire(filename);
      const env = {
        DOCKER_HOST: "unix:///fixture",
        LOCAL_PG16_DYNAMIC_GATE: "LOCAL_PG16_DYNAMIC_GATE",
        DATABASE_DYNAMIC_GATE_CANDIDATE_SHA: sha,
        ...(prepared ? { POL113_POL115_PREPARED_SHA: sha } : {})
      };
      const calls = [], staged = [];
      const order = [];
      const module = { exports: {} };
      const injected = {
        "node:child_process": { spawnSync(bin, args, options) {
          calls.push({ bin, args: [...args], env: options.env, timeout: options.timeout });
          const leaf = profiles.slice(0, 2).find(([runner]) => args[0] === path.join(__dirname, runner));
          if (leaf) order.push(leaf[0]);
          return { status: 0, stderr: "", stdout: args.includes("run") ? containerId : args.includes("port") ? "127.0.0.1:54321" : "" };
        } },
        "node:fs": { mkdtempSync: () => "/fixture", rmSync() {} },
        "./money-bigint-runner-runtime.cjs": { createCommandRuntime: () => ({ command() { throw new Error("unexpected real migration command"); } }) },
        "./local-staged-ci-dynamic.cjs": {
          CI_DYNAMIC_MIGRATION_LABEL: "synthetic",
          createCiDynamicMigrationFixture(options) {
            return { async migrate() { staged.push(...options.databaseNames); order.push(...options.databaseNames); } };
          }
        }
      };
      const source = readFileSync(filename, "utf8").replace("main().catch", "module.exports = main().catch");
      runInNewContext(source, {
        module, __dirname, console: { log() {} },
        process: { ...process, env, argv: [process.execPath, filename, ...(shard ? ["--shard", shard] : [])],
          stdout: { write() {} }, stderr: { write() {} } },
        require: id => injected[id] ?? load(id)
      }, { filename });
      await module.exports;
      if (shard && (!prepared || shard === "unknown")) {
        assert.equal(calls.length, 0);
        assert.equal(staged.length, 0);
        continue;
      }
      const batches = shard === "pol113_pol114" ? defaultBatches.slice(0, 1) :
        shard === "pol115_workbench" ? defaultBatches.slice(1) : defaultBatches;
      const testCalls = calls.filter(({ bin }) => bin === "pnpm");
      const prefix = prepared ? ["exec", "jest"] : ["test", "--"];
      const runtimeConfig = name === "run-pol113-http-local.cjs" ? ["--config", "jest.runtime.config.cjs"] : [];
      assert.deepEqual(testCalls.map(call => call.args), batches.map(specs =>
        ["--filter", "@jiangkong/api", ...prefix, "--runInBand", ...runtimeConfig, ...specs]
      ));
      assert.equal(staged.length, batches.length);
      const subRunners = calls.filter(({ args }) => profiles.slice(0, 2).some(([runner]) => args[0] === path.join(__dirname, runner)));
      for (const call of subRunners) assert.equal(call.env.POL113_POL115_PREPARED_SHA, prepared ? sha : undefined);
      if (name === profiles[0][0]) assert.equal(testCalls[0].timeout, 180_000);
      if (name === profiles[2][0]) {
        const [pol113, pol115] = profiles.map(([runner]) => runner);
        assert.deepEqual(order, shard === "pol113_pol114" ? [pol113, "jiangkong_pol114"] :
          shard === "pol115_workbench" ? [pol115, "jiangkong_pol115_spot_entry_test", "template_workbench"] :
            [pol113, pol115, "jiangkong_pol114", "jiangkong_pol115_spot_entry_test", "template_workbench"]);
      }
    }
  }
});

test("POL113-POL115 shard coverage partitions exactly 191 enabled cases without changing the aggregate", () => {
  const { POL113_POL115_GROUP, SHARDS, projectPol113Pol115Shard } = require("./pol113-pol115-shards.cjs");
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(group => group.id === POL113_POL115_GROUP);
  const listing = (...args) => {
    const result = spawnSync(process.execPath, [runnerPath, "--list", ...args], { encoding: "utf8", env: { PATH: "" } });
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  const aggregate = listing("--group", group.id);
  assert.equal(aggregate.shard, undefined);
  assert.equal(aggregate.coveredTests, 191);
  const shardNames = Object.keys(SHARDS);
  const shards = shardNames.map(shard => listing("--group", group.id, "--pol113-pol115-shard", shard));
  assert.deepEqual(shards.map(receipt => [receipt.shard, receipt.coveredFiles, receipt.coveredTests]),
    [["pol113_pol114", 2, 31], ["pol115_workbench", 9, 160]]);
  const allFiles = shards.flatMap(shard => shard.coveredGroups[0].testFiles);
  assert.equal(new Set(allFiles).size, 11);
  assert.deepEqual(allFiles.sort(), [...aggregate.coveredGroups[0].testFiles].sort());
  for (const shard of shardNames) assert.deepEqual(resolveGroupCommand(projectPol113Pol115Shard(group, shard)).args,
    [path.join(__dirname, "run-pol113-pol115-entry-local.cjs"), "--shard", shard]);
  assert.deepEqual(resolveGroupCommand(group).args, [path.join(__dirname, "run-pol113-pol115-entry-local.cjs")]);
  for (const args of [
    [],
    ["--automatic-only"],
    ["--group", "contract_settlement_v2"],
    ["--group", group.id, "--group", "contract_settlement_v2"]
  ]) assert.throws(() => parseArguments([...args, "--pol113-pol115-shard", shardNames[0]]), /POL113-POL115 数据库组/u);
  for (const bad of ["", "unknown", "constructor"]) {
    assert.throws(() => parseArguments(["--group", group.id, "--pol113-pol115-shard", bad]), /子分片无效|缺少值/u);
  }
  assert.throws(() => parseArguments(["--group", group.id, "--pol113-pol115-shard", shardNames[0],
    "--pol113-pol115-shard", shardNames[1]]), /不能重复/u);
  assert.throws(() => projectPol113Pol115Shard({ ...group, testFiles: group.testFiles.slice(1) }, shardNames[0]),
    /原登记测试一次/u);
});

test("POL113-POL115 rejects an incomplete or stale prepared-source SHA", () => {
  const { pol113Pol115JestArgs } = require("./pol113-pol115-jest-command.cjs");
  const sha = "a".repeat(40);
  const env = { LOCAL_PG16_DYNAMIC_GATE: "LOCAL_PG16_DYNAMIC_GATE", DATABASE_DYNAMIC_GATE_CANDIDATE_SHA: sha };
  for (const invalid of [
    { ...env, POL113_POL115_PREPARED_SHA: "b".repeat(40) },
    { ...env, POL113_POL115_PREPARED_SHA: "a" },
    { ...env, LOCAL_PG16_DYNAMIC_GATE: undefined, POL113_POL115_PREPARED_SHA: sha }
  ]) {
    assert.throws(() => pol113Pol115JestArgs([], invalid), /动态门候选版本不一致/u);
  }
});


test("POL108 prepared dispatch preserves every shard without rerunning pnpm lifecycle", () => {
  const { resolveGroupCommand } = require("./run-database-dynamic-gate-local.cjs");
  const manifest = loadManifest();
  for (const [id, shard] of [["operating_projection_pol108", "core"], ["operating_projection_pol108_facts", "facts"], ["operating_projection_pol108_impacts", "impacts"]]) {
    const group = manifest.coveredGroups.find(group => group.id === id);
    const result = resolveGroupCommand(group);
    assert.equal(result.command, process.execPath);
    assert.deepEqual(result.args, [path.join(__dirname, "run-pol108-operating-projection-local.cjs"), "--shard", shard]);
  }
});

test("remaining runner prepares once before all batches and invokes Jest without pretest", async () => {
  const Module = require("node:module");
  const filename = path.join(__dirname, "run-database-dynamic-remaining-local.cjs");
  const fixture = new Module(filename, module);
  fixture.filename = filename;
  fixture.paths = Module._nodeModulePaths(__dirname);
  fixture._compile(readFileSync(filename, "utf8").replace(/^#!.*\n/u, "") + `
module.exports.capturePreparation = async () => {
  const commands = [];
  assertSafeEnvironment = () => {};
  assertRepositoryState = async () => {};
  assertLocalDockerEndpoint = () => "unix:///fixture";
  freePort = async () => 1234;
  waitForPostgres = async () => {};
  migrate = async () => {};
  assertTerminalMigrationProof = async () => {};
  selectGroups = () => GROUPS.filter(g => !g.preTerminalMigrationFixture).slice(0, 2);
  run = async (bin, args) => { commands.push({bin, args}); return { stdout: "fixture-image" }; };
  await main({PATH: "fixture", DATABASE_DYNAMIC_GATE_CANDIDATE_SHA: "a".repeat(40)}, []);
  return commands;
};`, filename);
  const commands = await fixture.exports.capturePreparation();
  const build = commands.filter(c => c.args.includes("build"));
  const generate = commands.filter(c => c.args.includes("generate"));
  const tests = commands.filter(c => c.args.includes("--runInBand"));
  assert.equal(build.length, 1);
  assert.equal(generate.length, 1);
  assert.equal(tests.length, 2);
  assert.ok(commands.indexOf(generate[0]) < commands.indexOf(build[0]));
  for (const entry of tests) {
    assert.ok(commands.indexOf(build[0]) < commands.indexOf(entry));
    assert.equal(entry.args.includes("test"), false);
    assert.ok(entry.args.includes("jest"));
    assert.ok(entry.args.includes("--runTestsByPath"));
  }
});


test("outer gate delegates preparation only to the remaining runner that always prepares itself", async () => {
  assert.equal((await artifactLifecycleFixture(false)).preparations, 1);
  assert.equal((await artifactLifecycleFixture(false, "remaining_dynamic_postgresql16")).preparations, 0);
});

test("retained receipt fixtures copy only the history preceding the receipt migration", async () => {
  const { mkdtemp, readdir, rm } = require("node:fs/promises");
  const { preparePre160MigrationRoot } = require("./run-project-expense-receipt-concurrency-local.cjs");
  const workspace = await mkdtemp(path.join(require("node:os").tmpdir(), "receipt-prefix-"));
  const terminal = "20260728160000_project_expense_receipt_confirmation";
  try {
    const schema = await preparePre160MigrationRoot(workspace);
    const copied = (await readdir(path.join(path.dirname(schema), "migrations"))).sort();
    const current = (await readdir(path.join(__dirname, "migrations"))).sort();
    const expected = current.filter(name => /^\d{14}_/u.test(name) && name < terminal);
    assert.equal(expected.length, 112);
    assert.deepEqual(copied, [...expected, "migration_lock.toml"].sort());
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("contract finance remaining subgroup creates its own ledger write credential", () => {
  const group = remainingGroups.find(({ id }) => id === "affiliate_company_contract");
  assert.ok(group);
  const env = createRemainingRuntimeEnvironment({ PATH: "/usr/bin", OPERATING_LEDGER_DB_WRITE_SECRET: "caller-secret" }, "/tmp/gate", "postgresql://localhost/synthetic", group);
  assert.match(env.OPERATING_LEDGER_DB_WRITE_SECRET, /^[0-9a-f-]{36}$/u);
  assert.notEqual(env.OPERATING_LEDGER_DB_WRITE_SECRET, "caller-secret");
});

test("contract settlement V2 runner isolates seed files per run and cleans only its temporary storage", async () => {
  const Module = require("node:module");
  const { mkdtemp, readFile, rm, stat, writeFile } = require("node:fs/promises");
  const filename = path.join(__dirname, "run-contract-settlement-v2-local.cjs");
  const fixture = new Module(filename, module);
  fixture.filename = filename;
  fixture.paths = Module._nodeModulePaths(__dirname);
  const requireFromFixture = fixture.require.bind(fixture);
  fixture.require = name => {
    if (name !== "./local-staged-ci-dynamic.cjs") return requireFromFixture(name);
    return {
      CI_DYNAMIC_MIGRATION_LABEL: "jg.local-ci-dynamic-migration",
      createCiDynamicMigrationFixture({ ciFixture, container, databaseNames }) {
        assert.equal(ciFixture, "DYNAMIC_CONTRACT_SETTLEMENT_V2");
        assert.equal(container.id, "1".repeat(64));
        assert.match(container.name, /^jiangkong-contract-settlement-v2-/u);
        assert.match(container.runId, /^[0-9a-f-]{36}$/u);
        assert.deepEqual(databaseNames, ["jiangkong_contract_bill_batch_test"]);
        return { async migrate({ databaseUrl, runtimeEnv }) {
          assert.equal(runtimeEnv.DATABASE_URL, databaseUrl);
          assert.match(databaseUrl, /@127\.0\.0\.1:1234\//u);
        } };
      }
    };
  };
  fixture._compile(readFileSync(filename, "utf8").replace(/^#!.*\n/u, "") + `
module.exports.captureSeedStorage = async () => {
  const environments = [];
  freePort = async () => 1234;
  waitForPostgres = async () => {};
  run = async (_bin, args, options = {}) => {
    if (args.includes("context")) return "unix:///fixture";
    if (args[0] === "run") return "1".repeat(64);
    if (options.env?.DATABASE_URL) environments.push({ args, env: options.env, cwd: options.cwd });
    if (args.some(arg => arg.endsWith("seed.cjs"))) {
      const { mkdir, writeFile } = require("node:fs/promises");
      await mkdir(options.env.FILE_STORAGE_ROOT, { recursive: true });
      await writeFile(path.join(options.env.FILE_STORAGE_ROOT, "synthetic-seed-file"), "this run only");
    }
    return "";
  };
  await main();
  return environments;
};`, filename);
  const previous = {
    evidence: process.env.CONTRACT_SETTLEMENT_V2_LOCAL_EVIDENCE_PATH,
    storage: process.env.FILE_STORAGE_ROOT
  };
  const existingRoot = await mkdtemp(path.join(require("node:os").tmpdir(), "v2-existing-private-"));
  const existingFile = path.join(existingRoot, "synthetic-existing-file");
  await writeFile(existingFile, "preserve this external file");
  process.env.CONTRACT_SETTLEMENT_V2_LOCAL_EVIDENCE_PATH = path.join(existingRoot, "synthetic-v2-evidence.json");
  process.env.FILE_STORAGE_ROOT = existingRoot;
  try {
    const roots = [];
    for (let run = 0; run < 2; run += 1) {
      const commands = await fixture.exports.captureSeedStorage();
      const seed = commands.find(({ args }) => args.includes("seed") || args.some(arg => arg.endsWith("seed.cjs")));
      assert.ok(seed, "exercise the actual runner's seed invocation");
      assert.equal(seed.env.FILE_STORAGE_DRIVER, "local");
      const storage = seed.env.FILE_STORAGE_ROOT;
      assert.ok(path.isAbsolute(storage));
      assert.notEqual(storage, process.env.FILE_STORAGE_ROOT);
      assert.match(storage, /jiangkong-contract-settlement-v2-[^/\\]+[/\\]storage[/\\]private$/u);
      assert.equal(seed.cwd, path.dirname(path.dirname(storage)), "seed resolves its private files from its working directory");
      assert.ok(commands.some(({ args }) => args.includes("build")), "preserve the seed prerequisite build");
      for (const command of commands) assert.equal(command.env.FILE_STORAGE_ROOT, storage);
      await assert.rejects(stat(path.dirname(path.dirname(storage))), { code: "ENOENT" });
      assert.equal(await readFile(existingFile, "utf8"), "preserve this external file");
      roots.push(storage);
    }
    assert.notEqual(roots[0], roots[1]);
  } finally {
    for (const [name, value] of [["CONTRACT_SETTLEMENT_V2_LOCAL_EVIDENCE_PATH", previous.evidence], ["FILE_STORAGE_ROOT", previous.storage]]) {
      if (value === undefined) delete process.env[name]; else process.env[name] = value;
    }
    await rm(existingRoot, { recursive: true, force: true });
  }
});

for (const [name, bypassDatabase] of [
  ['run-payment-execution-concurrency-local.cjs', 'verifyRetainedMigration = async () => {}; runPrismaMigrate = async () => {}; assertSeedPaymentExecutionClosedLoop = async () => {};'],
  ['run-pol214-authority-concurrency-local.cjs', 'createFixture = async () => ({}); runAuthorityAssertions = async () => {};'],
  ['run-draft-lifecycle-local.cjs', ''],
]) {
  test(`${name} keeps both seed runs inside owned storage and preserves external files`, async () => {
    const Module = require('node:module');
    const { mkdtemp, mkdir, readFile, rm, stat, writeFile } = require('node:fs/promises');
    const filename = path.join(__dirname, name);
    const externalRoot = await mkdtemp(path.join(require('node:os').tmpdir(), 'seed-storage-external-'));
    const externalFile = path.join(externalRoot, 'preserve-sentinel');
    await writeFile(externalFile, 'external bytes unchanged');
    const previous = { driver: process.env.FILE_STORAGE_DRIVER, root: process.env.FILE_STORAGE_ROOT };
    process.env.FILE_STORAGE_DRIVER = 'cos';
    process.env.FILE_STORAGE_ROOT = externalRoot;
    const roots = [];
    try {
      for (let iteration = 0; iteration < 2; iteration += 1) {
        const calls = [];
        const fixture = new Module(filename, module);
        fixture.filename = filename;
        fixture.paths = Module._nodeModulePaths(__dirname);
        const originalRequire = fixture.require.bind(fixture);
        fixture.require = id => {
          if (id === '@prisma/client') return { PrismaClient: class { async $disconnect() {} }, Prisma: {} };
          if (id !== './money-bigint-runner-runtime.cjs') return originalRequire(id);
          const runtime = originalRequire(id);
          return { ...runtime, createCommandRuntime: ({ defaultCwd }) => ({
            stopAll: async () => {},
            command: async (_bin, args, options = {}) => {
              if (options.env?.DATABASE_URL && !/^docker(?:\.exe)?$/u.test(path.basename(_bin))) calls.push({ args, cwd: options.cwd ?? defaultCwd, env: options.env });
              if (args.includes('seed') || args.some(arg => arg.endsWith('seed.cjs'))) {
                const storage = options.env.FILE_STORAGE_ROOT;
                assert.equal(options.env.FILE_STORAGE_DRIVER, 'local');
                assert.ok(path.isAbsolute(storage));
                assert.notEqual(storage, externalRoot);
                assert.equal(path.basename(storage), 'private');
                assert.equal(path.basename(path.dirname(storage)), 'storage');
                assert.equal(options.cwd ?? defaultCwd, path.dirname(path.dirname(storage)), 'real seed resolves files from its working directory');
                await mkdir(storage, { recursive: true });
                await writeFile(path.join(storage, 'synthetic-seed-output'), 'this run only');
              }
              return { stdout: '"unix:///fixture"', stderr: '', code: 0 };
            },
          }) };
        };
        // These runners are instrumented filesystem fixtures, not real PG runs.
        // Capture their console output locally instead of sending runner logs
        // through node:test's child-v8 result stream on Node 20.
        const outputCapture = `const fixtureOutput = []; const console = {
          log: (...args) => fixtureOutput.push({level: 'log', args}),
          error: (...args) => fixtureOutput.push({level: 'error', args})
        };\n`;
        fixture._compile(outputCapture + readFileSync(filename, 'utf8').replace(/^#!.*\n/u, '') + `\nfreePort = async () => 1234; waitForPostgres = async () => {}; ${bypassDatabase} module.exports.captureStorage = main; module.exports.fixtureOutput = fixtureOutput;\n`, filename);
        await fixture.exports.captureStorage();
        assert.deepEqual(fixture.exports.fixtureOutput.filter(entry => entry.level === "error"), []);
        const seeds = calls.filter(({ args }) => args.includes('seed') || args.some(arg => arg.endsWith('seed.cjs')));
        assert.equal(seeds.length, name.startsWith('run-payment-') ? 2 : 1);
        const storage = seeds[0].env.FILE_STORAGE_ROOT;
        for (const call of calls) {
          assert.equal(call.env.FILE_STORAGE_DRIVER, "local");
          assert.equal(call.env.FILE_STORAGE_ROOT, storage);
        }
        await assert.rejects(stat(path.dirname(path.dirname(storage))), { code: 'ENOENT' });
        assert.equal(await readFile(externalFile, 'utf8'), 'external bytes unchanged');
        roots.push(storage);
      }
      assert.notEqual(roots[0], roots[1]);
    } finally {
      for (const [key, value] of [['FILE_STORAGE_DRIVER', previous.driver], ['FILE_STORAGE_ROOT', previous.root]]) {
        if (value === undefined) delete process.env[key]; else process.env[key] = value;
      }
      await rm(externalRoot, { recursive: true, force: true });
    }
  });
}

test("authority overlap probe cannot pass because an unrelated constraint rejected its fixture", async () => {
  const Module = require("node:module");
  const filename = path.join(__dirname, "run-pol214-authority-concurrency-local.cjs");
  const fixture = new Module(filename, module);
  fixture.filename = filename;
  fixture.paths = Module._nodeModulePaths(__dirname);
  fixture._compile(readFileSync(filename, "utf8") + "\nmodule.exports.expectReject = expectReject;", filename);
  await assert.rejects(
    fixture.exports.expectReject(Promise.reject(new Error("unrelated unique constraint")), "区间重叠", /effective ranges overlap/u),
    /未命中预期约束/u
  );
  await fixture.exports.expectReject(Promise.reject(new Error("POL-214 guarantee obligation effective ranges overlap")), "区间重叠", /effective ranges overlap/u);
  await assert.rejects(fixture.exports.expectReject(Promise.resolve(), "区间重叠", /effective ranges overlap/u), /未拒绝/u);
});

test("draft rollback probe keeps a paid seed request intact and tests a new unpaid draft", async () => {
  const Module = require("node:module");
  const filename = path.join(__dirname, "verify-draft-lifecycle.cjs");
  const fixture = new Module(filename, module);
  fixture.filename = filename;
  fixture.paths = Module._nodeModulePaths(__dirname);
  fixture._compile(readFileSync(filename, "utf8") + `
module.exports.useSyntheticSnapshot = () => {
  verifyReadOnly = async () => ({ originalPaidAmountCents: "50" });
  readProbeFacts = async () => ({ contract: { id: "contract" }, payment: { id: "paid-source" }, template: { id: "template" } });
};`, filename);
  fixture.exports.useSyntheticSnapshot();
  const paidSource = { id: "paid-source", code: "PAID-SOURCE", status: "partially_paid", requestedAmountCents: 100n, approvedAmountCents: 100n, paidAmountCents: 50n, createdAt: new Date(), updatedAt: new Date() };
  let draft;
  let paymentWrites = 0;
  const tx = {
    contractVersion: {
      findUnique: async () => ({ id: "contract", amountCents: 100n }),
      update: async () => ({ amountCents: 100n })
    },
    paymentRequest: {
      findUnique: async () => ({ ...paidSource }),
      create: async ({ data }) => {
        assert.notEqual(data.id, paidSource.id);
        assert.notEqual(data.code, paidSource.code);
        assert.equal(data.status, "draft");
        assert.equal(data.paidAmountCents, 0n);
        assert.equal(data.approvedAmountCents, null);
        assert.equal(data.requestedAmountCents, 1n);
        draft = { id: "new-unpaid-probe", ...data };
        return draft;
      },
      update: async ({ where, data }) => {
        assert.notEqual(where.id, paidSource.id, "never abandon the paid source");
        assert.ok(draft && where.id === draft.id);
        assert.equal(data.status, "abandoned");
        paymentWrites += 1;
        return { ...draft, ...data };
      }
    },
    contractBusinessTemplateVersion: {
      findUnique: async () => ({ id: "template" }),
      update: async () => ({})
    }
  };
  let forcedRollback = false;
  await fixture.exports.verifyRollbackProbe({
    $transaction: async (body) => {
      try { return await body(tx); }
      catch (error) { forcedRollback = error.message === "ROLLBACK_DRAFT_LIFECYCLE_PROBE"; throw error; }
    }
  });
  assert.equal(paymentWrites, 1);
  assert.equal(forcedRollback, true);
  assert.equal(paidSource.status, "partially_paid");
  assert.equal(paidSource.paidAmountCents, 50n);
});

test("employee onboarding prepares once and gives both Jest batches their own command budget", async () => {
  const runner = path.join(__dirname, "run-employee-onboarding-local.cjs");
  const source = readFileSync(runner, "utf8").replace("\nverify().finally(", "\nreturn verify().finally(");
  const run = new Function("require", "process", "console", "__dirname", source);
  const id = "a".repeat(64);
  const denials = [
    "unexpected effective table privileges", "unexpected effective column privileges", "unexpected effective table privileges",
    "role administration privileges", "role administration privileges", "role administration privileges",
    "server mutation privileges", "server mutation privileges", "unexpected effective sequence privileges"
  ];
  for (const failFirstBatch of [false, true]) {
    const invocations = [];
    const directoriesRemoved = [];
    let grants = 0;
    const fakeProcess = { env: { NODE_ENV: "test", DOCKER_HOST: "unix:///fixture" }, stdout: { write() {} } };
    const child = (bin, args, options) => {
      invocations.push({ bin, args, options });
      if (bin === "pnpm") {
        if (failFirstBatch && args.includes("jest")) return { status: null, error: { code: "ETIMEDOUT" } };
        return { status: 0, stdout: "", stderr: "" };
      }
      assert.equal(bin, "docker");
      let stdout = "";
      if (args[2] === "run") stdout = id;
      if (args[2] === "port") stdout = "127.0.0.1:1234";
      if (args.at(-1) === "SELECT has_table_privilege('onboarding_runtime', 'public.\"AuthRateLimit\"', 'DELETE');") stdout = "f";
      if (args.includes("--file=/tmp/onboarding-grants.sql")) {
        const denial = denials[grants++ - 2];
        if (denial) return { status: 3, stdout: "", stderr: denial };
      }
      return { status: 0, stdout, stderr: "" };
    };
    const imports = {
      "node:child_process": { spawnSync: child },
      "node:fs": { mkdtempSync: prefix => prefix + "fixture", rmSync: directory => directoriesRemoved.push(directory) },
      "./local-staged-ci-dynamic.cjs": { CI_DYNAMIC_MIGRATION_LABEL: "fixture", createCiDynamicMigrationFixture: () => ({ async migrate() {} }) }
    };
    await run(name => imports[name] ?? require(name), fakeProcess, { log() {}, error() {} }, __dirname);
    const pnpm = invocations.filter(call => call.bin === "pnpm");
    const lifecycle = ["--filter", "@jiangkong/api", "run", "pretest"];
    const jest = ["--filter", "@jiangkong/api", "exec", "jest", "--runInBand", "--runTestsByPath"];
    const first = [...jest, "src/database/personnel-lifecycle-http-postgres.spec.ts"];
    const second = [...jest, "src/database/employee-onboarding-http-postgres.spec.ts", "src/database/project-roster-http-postgres.spec.ts",
      "src/database/employee-role-consistency-http-postgres.spec.ts", "src/database/employee-phone-reuse-postgres.spec.ts",
      "src/database/personnel-roster-read-http-postgres.spec.ts"];
    assert.deepEqual(pnpm.map(call => call.args), failFirstBatch ? [lifecycle, first] : [lifecycle, first, second]);
    for (const { options } of pnpm) {
      assert.equal(options.timeout, 180_000);
      assert.equal(options.env, pnpm[0].options.env);
      const database = new URL(options.env.DATABASE_URL);
      assert.equal(database.username, "onboarding_runtime");
      assert.equal(database.host, "127.0.0.1:1234");
      assert.equal(database.pathname, "/onboarding");
      assert.equal(options.env.RUN_EMPLOYEE_ONBOARDING_PG16, "1");
    }
    assert.deepEqual(invocations.at(-1).args, ["--host", "unix:///fixture", "rm", "--force", "--volumes", id]);
    assert.equal(directoriesRemoved.length, 1);
    assert.equal(fakeProcess.exitCode, failFirstBatch ? 1 : undefined);
  }
});

test("356 admits contract_simple_takeover with exact SHA while 355 fails closed", () => {
  const manifest = loadManifest();
  const group = manifest.coveredGroups.find(item => item.id === "contract_simple_takeover");
  assert.ok(group);
  assert.equal(group.pendingTests, 3);
  assert.deepEqual(group.testFiles, [{
    path: "services/api/src/contract-takeover/contract-simple-takeover.e2e.pg.spec.ts",
    pendingTests: 3,
    suiteStatus: "fully_pending",
    runFlag: "RUN_SIMPLE_TAKEOVER_E2E_PG16",
    databaseEnv: ["DATABASE_URL"]
  }]);
  const sha = "c".repeat(40);
  const resolved = resolveGroupCommand(group, { candidateSha: sha, migrationCount: 356 });
  assert.equal(resolved.command, "bash");
  assert.match(resolved.args[0], /services\/api\/prisma\/run-contract-simple-takeover-356\.sh$/u);
  assert.deepEqual(resolved.args.slice(1), [sha]);
  assert.throws(() => resolveGroupCommand(group, { migrationCount: 356 }), /完整候选 SHA/u);
  assert.throws(() => resolveGroupCommand(group, { candidateSha: sha, migrationCount: 355 }), /355 PostgreSQL 动态组未接入/u);
});
