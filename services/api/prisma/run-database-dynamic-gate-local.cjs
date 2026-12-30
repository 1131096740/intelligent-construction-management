#!/usr/bin/env node
"use strict";

const { spawn } = require("node:child_process");
const {
  existsSync,
  readFileSync,
  readdirSync,
  statSync
} = require("node:fs");
const { mkdtemp, rm } = require("node:fs/promises");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { Script } = require("node:vm");
const {
  assertManifestBaseline,
  deriveMigrationBaseline
} = require("./migration-baseline.cjs");
const { resolveCorepackHome } = require("./money-bigint-runner-runtime.cjs");
const {
  POL113_POL115_GROUP, pol113Pol115Batches, assertPol113Pol115Coverage, projectPol113Pol115Shard
} = require("./pol113-pol115-shards.cjs");

const gate334 = require("./dynamic-gate-334.cjs");
const gate346 = require("./dynamic-gate-346.cjs");
const gate349 = require("./dynamic-gate-349.cjs");
const gate352 = require("./dynamic-gate-352.cjs");
const gate353 = require("./dynamic-gate-353.cjs");
const exactGates = new Map([
  [334, { commandFor: gate334.commandFor334, unadmittedGroups: gate334.unadmittedGroups334 }],
  [346, { commandFor: gate346.commandFor346, unadmittedGroups: gate346.unadmittedGroups346,
    matchesBaseline: gate346.matchesBaseline346, issue418Tests: gate346.issue418Tests346 }],
  [349, { commandFor: gate349.commandFor349, unadmittedGroups: gate349.unadmittedGroups349,
    matchesBaseline: gate349.matchesBaseline349, issue418Tests: gate349.issue418Tests349 }],
  [352, { commandFor: gate352.commandFor352, unadmittedGroups: gate352.unadmittedGroups352,
    matchesBaseline: gate352.matchesBaseline352, issue418Tests: gate352.issue418Tests352 }],
  [353, { commandFor: gate353.commandFor353, unadmittedGroups: gate353.unadmittedGroups353,
    matchesBaseline: gate353.matchesBaseline353, issue418Tests: gate353.issue418Tests353 }],
  [354, { commandFor: gate353.commandFor354, unadmittedGroups: gate353.unadmittedGroups354,
    matchesBaseline: gate353.matchesBaseline354, issue418Tests: gate353.issue418Tests353 }],
  [355, { commandFor: gate353.commandFor355, unadmittedGroups: gate353.unadmittedGroups355,
    matchesBaseline: gate353.matchesBaseline355, issue418Tests: gate353.issue418Tests353 }],
  [356, { commandFor: gate353.commandFor356, unadmittedGroups: gate353.unadmittedGroups356,
    matchesBaseline: gate353.matchesBaseline356, issue418Tests: gate353.issue418Tests353 }],
  [358, { commandFor: gate353.commandFor358, unadmittedGroups: gate353.unadmittedGroups358,
    matchesBaseline: gate353.matchesBaseline358, issue418Tests: gate353.issue418Tests353 }],
  [359, { commandFor: gate353.commandFor359, unadmittedGroups: gate353.unadmittedGroups359,
    matchesBaseline: gate353.matchesBaseline359, issue418Tests: gate353.issue418Tests353 }],
  [360, { commandFor: gate353.commandFor360, unadmittedGroups: gate353.unadmittedGroups360,
    matchesBaseline: gate353.matchesBaseline360, issue418Tests: gate353.issue418Tests353 }],
  [361, { commandFor: gate353.commandFor361, unadmittedGroups: gate353.unadmittedGroups361,
    matchesBaseline: gate353.matchesBaseline361, issue418Tests: gate353.issue418Tests353 }],
  [362, { commandFor: gate353.commandFor362, unadmittedGroups: gate353.unadmittedGroups362,
    matchesBaseline: gate353.matchesBaseline362, issue418Tests: gate353.issue418Tests353 }],
  [363, { commandFor: gate353.commandFor363, unadmittedGroups: gate353.unadmittedGroups363,
    matchesBaseline: gate353.matchesBaseline363, issue418Tests: gate353.issue418Tests353 }],
  [364, { commandFor: gate353.commandFor364, unadmittedGroups: gate353.unadmittedGroups364,
    matchesBaseline: gate353.matchesBaseline364, issue418Tests: gate353.issue418Tests353 }],
  [365, { commandFor: gate353.commandFor365, unadmittedGroups: gate353.unadmittedGroups365,
    matchesBaseline: gate353.matchesBaseline365, issue418Tests: gate353.issue418Tests353 }],
  [366, { commandFor: gate353.commandFor366, unadmittedGroups: gate353.unadmittedGroups366,
    matchesBaseline: gate353.matchesBaseline366, issue418Tests: gate353.issue418Tests353 }],
  [367, { commandFor: gate353.commandFor367, unadmittedGroups: gate353.unadmittedGroups367,
    matchesBaseline: gate353.matchesBaseline367, issue418Tests: gate353.issue418Tests353 }],
  [368, { commandFor: gate353.commandFor368, unadmittedGroups: gate353.unadmittedGroups368,
    matchesBaseline: gate353.matchesBaseline368, issue418Tests: gate353.issue418Tests353 }],
  [369, { commandFor: gate353.commandFor369, unadmittedGroups: gate353.unadmittedGroups369,
    matchesBaseline: gate353.matchesBaseline369, issue418Tests: gate353.issue418Tests353 }],
  [370, { commandFor: gate353.commandFor370, unadmittedGroups: gate353.unadmittedGroups370,
    matchesBaseline: gate353.matchesBaseline370, issue418Tests: gate353.issue418Tests353 }],
  [371, { commandFor: gate353.commandFor371, unadmittedGroups: gate353.unadmittedGroups371,
    matchesBaseline: gate353.matchesBaseline371, issue418Tests: gate353.issue418Tests353 }],
  [372, { commandFor: gate353.commandFor372, unadmittedGroups: gate353.unadmittedGroups372,
    matchesBaseline: gate353.matchesBaseline372, issue418Tests: gate353.issue418Tests353 }],
  [373, { commandFor: gate353.commandFor373, unadmittedGroups: gate353.unadmittedGroups373,
    matchesBaseline: gate353.matchesBaseline373, issue418Tests: gate353.issue418Tests353 }],
  [374, { commandFor: gate353.commandFor374, unadmittedGroups: gate353.unadmittedGroups374,
    matchesBaseline: gate353.matchesBaseline374, issue418Tests: gate353.issue418Tests353 }],
  [375, { commandFor: gate353.commandFor375, unadmittedGroups: gate353.unadmittedGroups375,
    matchesBaseline: gate353.matchesBaseline375, issue418Tests: gate353.issue418Tests353 }],
  [376, { commandFor: gate353.commandFor376, unadmittedGroups: gate353.unadmittedGroups376,
    matchesBaseline: gate353.matchesBaseline376, issue418Tests: gate353.issue418Tests353 }],
  [377, { commandFor: gate353.commandFor377, unadmittedGroups: gate353.unadmittedGroups377,
    matchesBaseline: gate353.matchesBaseline377, issue418Tests: gate353.issue418Tests353 }],
  [378, { commandFor: gate353.commandFor378, unadmittedGroups: gate353.unadmittedGroups378,
    matchesBaseline: gate353.matchesBaseline378, issue418Tests: gate353.issue418Tests353 }],
  [379, { commandFor: gate353.commandFor379, unadmittedGroups: gate353.unadmittedGroups379,
    matchesBaseline: gate353.matchesBaseline379, issue418Tests: gate353.issue418Tests353 }],
  [380, { commandFor: gate353.commandFor380, unadmittedGroups: gate353.unadmittedGroups380,
    matchesBaseline: gate353.matchesBaseline380, issue418Tests: gate353.issue418Tests353 }],
  [381, { commandFor: gate353.commandFor381, unadmittedGroups: gate353.unadmittedGroups381,
    matchesBaseline: gate353.matchesBaseline381, issue418Tests: gate353.issue418Tests353 }],
  [382, { commandFor: gate353.commandFor382, unadmittedGroups: gate353.unadmittedGroups382,
    matchesBaseline: gate353.matchesBaseline382, issue418Tests: gate353.issue418Tests353 }],
  [383, { commandFor: gate353.commandFor383, unadmittedGroups: gate353.unadmittedGroups383,
    matchesBaseline: gate353.matchesBaseline383, issue418Tests: gate353.issue418Tests353 }],
  [384, { commandFor: gate353.commandFor384, unadmittedGroups: gate353.unadmittedGroups384,
    matchesBaseline: gate353.matchesBaseline384, issue418Tests: gate353.issue418Tests353 }],
  [385, { commandFor: gate353.commandFor385, unadmittedGroups: gate353.unadmittedGroups385,
    matchesBaseline: gate353.matchesBaseline385, issue418Tests: gate353.issue418Tests353 }],
  [386, { commandFor: gate353.commandFor386, unadmittedGroups: gate353.unadmittedGroups386,
    matchesBaseline: gate353.matchesBaseline386, issue418Tests: gate353.issue418Tests353 }],
  [387, { commandFor: gate353.commandFor387, unadmittedGroups: gate353.unadmittedGroups387,
    matchesBaseline: gate353.matchesBaseline387, issue418Tests: gate353.issue418Tests353 }],
  [388, { commandFor: gate353.commandFor388, unadmittedGroups: gate353.unadmittedGroups388,
    matchesBaseline: gate353.matchesBaseline388, issue418Tests: gate353.issue418Tests353 }],
  [389, { commandFor: gate353.commandFor389, unadmittedGroups: gate353.unadmittedGroups389,
    matchesBaseline: gate353.matchesBaseline389, issue418Tests: gate353.issue418Tests353 }],
  [390, { commandFor: gate353.commandFor390, unadmittedGroups: gate353.unadmittedGroups390,
    matchesBaseline: gate353.matchesBaseline390, issue418Tests: gate353.issue418Tests353 }],
  [391, { commandFor: gate353.commandFor391, unadmittedGroups: gate353.unadmittedGroups391,
    matchesBaseline: gate353.matchesBaseline391, issue418Tests: gate353.issue418Tests353 }],
  [392, { commandFor: gate353.commandFor392, unadmittedGroups: gate353.unadmittedGroups392,
    matchesBaseline: gate353.matchesBaseline392, issue418Tests: gate353.issue418Tests353 }],
  [393, { commandFor: gate353.commandFor393, unadmittedGroups: gate353.unadmittedGroups393,
    matchesBaseline: gate353.matchesBaseline393, issue418Tests: gate353.issue418Tests353 }],
  [394, { commandFor: gate353.commandFor394, unadmittedGroups: gate353.unadmittedGroups394,
    matchesBaseline: gate353.matchesBaseline394, issue418Tests: gate353.issue418Tests353 }],
  [395, { commandFor: gate353.commandFor395, unadmittedGroups: gate353.unadmittedGroups395,
    matchesBaseline: gate353.matchesBaseline395, issue418Tests: gate353.issue418Tests353 }],
  [396, { commandFor: gate353.commandFor396, unadmittedGroups: gate353.unadmittedGroups396,
    matchesBaseline: gate353.matchesBaseline396, issue418Tests: gate353.issue418Tests353 }],
  [397, { commandFor: gate353.commandFor397, unadmittedGroups: gate353.unadmittedGroups397,
    matchesBaseline: gate353.matchesBaseline397, issue418Tests: gate353.issue418Tests353 }],
  [398, { commandFor: gate353.commandFor398, unadmittedGroups: gate353.unadmittedGroups398,
    matchesBaseline: gate353.matchesBaseline398, issue418Tests: gate353.issue418Tests353 }],
  [399, { commandFor: gate353.commandFor399, unadmittedGroups: gate353.unadmittedGroups399,
    matchesBaseline: gate353.matchesBaseline399, issue418Tests: gate353.issue418Tests353 }],
  [400, { commandFor: gate353.commandFor400, unadmittedGroups: gate353.unadmittedGroups400,
    matchesBaseline: gate353.matchesBaseline400, issue418Tests: gate353.issue418Tests353 }],
  [401, { commandFor: gate353.commandFor401, unadmittedGroups: gate353.unadmittedGroups401,
    matchesBaseline: gate353.matchesBaseline401, issue418Tests: gate353.issue418Tests353 }],
  [402, { commandFor: gate353.commandFor402, unadmittedGroups: gate353.unadmittedGroups402,
    matchesBaseline: gate353.matchesBaseline402, issue418Tests: gate353.issue418Tests353 }],
  [403, { commandFor: gate353.commandFor403, unadmittedGroups: gate353.unadmittedGroups403,
    matchesBaseline: gate353.matchesBaseline403, issue418Tests: gate353.issue418Tests353 }],
  [404, { commandFor: gate353.commandFor404, unadmittedGroups: gate353.unadmittedGroups404,
    matchesBaseline: gate353.matchesBaseline404, issue418Tests: gate353.issue418Tests353 }],
  [405, { commandFor: gate353.commandFor405, unadmittedGroups: gate353.unadmittedGroups405,
    matchesBaseline: gate353.matchesBaseline405, issue418Tests: gate353.issue418Tests353 }],
  [406, { commandFor: gate353.commandFor406, unadmittedGroups: gate353.unadmittedGroups406,
    matchesBaseline: gate353.matchesBaseline406, issue418Tests: gate353.issue418Tests353 }],
  [407, { commandFor: gate353.commandFor407, unadmittedGroups: gate353.unadmittedGroups407,
    matchesBaseline: gate353.matchesBaseline407, issue418Tests: gate353.issue418Tests353 }],
  [408, { commandFor: gate353.commandFor408, unadmittedGroups: gate353.unadmittedGroups408,
    matchesBaseline: gate353.matchesBaseline408, issue418Tests: gate353.issue418Tests353 }],
  [409, { commandFor: gate353.commandFor409, unadmittedGroups: gate353.unadmittedGroups409,
    matchesBaseline: gate353.matchesBaseline409, issue418Tests: gate353.issue418Tests353 }],
  [410, { commandFor: gate353.commandFor410, unadmittedGroups: gate353.unadmittedGroups410,
    matchesBaseline: gate353.matchesBaseline410, issue418Tests: gate353.issue418Tests353 }],
  [411, { commandFor: gate353.commandFor411, unadmittedGroups: gate353.unadmittedGroups411,
    matchesBaseline: gate353.matchesBaseline411, issue418Tests: gate353.issue418Tests353 }],
  [412, { commandFor: gate353.commandFor412, unadmittedGroups: gate353.unadmittedGroups412,
    matchesBaseline: gate353.matchesBaseline412, issue418Tests: gate353.issue418Tests353 }],
  [413, { commandFor: gate353.commandFor413, unadmittedGroups: gate353.unadmittedGroups413,
    matchesBaseline: gate353.matchesBaseline413, issue418Tests: gate353.issue418Tests353 }],
  [414, { commandFor: gate353.commandFor414, unadmittedGroups: gate353.unadmittedGroups414,
    matchesBaseline: gate353.matchesBaseline414, issue418Tests: gate353.issue418Tests353 }],
  [415, { commandFor: gate353.commandFor415, unadmittedGroups: gate353.unadmittedGroups415,
    matchesBaseline: gate353.matchesBaseline415, issue418Tests: gate353.issue418Tests353 }],
  [416, { commandFor: gate353.commandFor416, unadmittedGroups: gate353.unadmittedGroups416,
    matchesBaseline: gate353.matchesBaseline416, issue418Tests: gate353.issue418Tests353 }],
  [417, { commandFor: gate353.commandFor417, unadmittedGroups: gate353.unadmittedGroups417,
    matchesBaseline: gate353.matchesBaseline417, issue418Tests: gate353.issue418Tests353 }],
  [418, { commandFor: gate353.commandFor418, unadmittedGroups: gate353.unadmittedGroups418,
    matchesBaseline: gate353.matchesBaseline418, issue418Tests: gate353.issue418Tests353 }],
  [419, { commandFor: gate353.commandFor419, unadmittedGroups: gate353.unadmittedGroups419,
    matchesBaseline: gate353.matchesBaseline419, issue418Tests: gate353.issue418Tests353 }],
  [420, { commandFor: gate353.commandFor420, unadmittedGroups: gate353.unadmittedGroups420,
    matchesBaseline: gate353.matchesBaseline420, issue418Tests: gate353.issue418Tests353 }],
  [421, { commandFor: gate353.commandFor421, unadmittedGroups: gate353.unadmittedGroups421,
    matchesBaseline: gate353.matchesBaseline421, issue418Tests: gate353.issue418Tests353 }],
  [422, { commandFor: gate353.commandFor422, unadmittedGroups: gate353.unadmittedGroups422,
    matchesBaseline: gate353.matchesBaseline422, issue418Tests: gate353.issue418Tests353 }],
  [423, { commandFor: gate353.commandFor423, unadmittedGroups: gate353.unadmittedGroups423,
    matchesBaseline: gate353.matchesBaseline423, issue418Tests: gate353.issue418Tests353 }],
  [424, { commandFor: gate353.commandFor424, unadmittedGroups: gate353.unadmittedGroups424,
    matchesBaseline: gate353.matchesBaseline424, issue418Tests: gate353.issue418Tests353 }],
  [425, { commandFor: gate353.commandFor425, unadmittedGroups: gate353.unadmittedGroups425,
    matchesBaseline: gate353.matchesBaseline425, issue418Tests: gate353.issue418Tests353 }],
  [426, { commandFor: gate353.commandFor426, unadmittedGroups: gate353.unadmittedGroups426,
    matchesBaseline: gate353.matchesBaseline426, issue418Tests: gate353.issue418Tests353 }],
  [427, { commandFor: gate353.commandFor427, unadmittedGroups: gate353.unadmittedGroups427,
    matchesBaseline: gate353.matchesBaseline427, issue418Tests: gate353.issue418Tests353 }],
  [428, { commandFor: gate353.commandFor428, unadmittedGroups: gate353.unadmittedGroups428,
    matchesBaseline: gate353.matchesBaseline428, issue418Tests: gate353.issue418Tests353 }],
  [429, { commandFor: gate353.commandFor429, unadmittedGroups: gate353.unadmittedGroups429,
    matchesBaseline: gate353.matchesBaseline429, issue418Tests: gate353.issue418Tests353 }],
  [430, { commandFor: gate353.commandFor430, unadmittedGroups: gate353.unadmittedGroups430,
    matchesBaseline: gate353.matchesBaseline430, issue418Tests: gate353.issue418Tests353 }]
]);

const root = path.resolve(__dirname, "../../..");
const manifestPath = path.join(
  __dirname,
  "database-dynamic-gate-manifest.json"
);
const migrationRoot = path.join(__dirname, "migrations");
const apiSourceRoot = path.join(root, "services", "api", "src");
const pnpm =
  process.env.PNPM_BIN?.trim() ||
  (process.platform === "win32" ? "pnpm.cmd" : "pnpm");
const docker = process.platform === "win32" ? "docker.exe" : "docker";
const SHA_PATTERN = /^[0-9a-f]{40}$/iu;
const SUITE_STATUSES = new Set(["fully_pending", "partial_pending"]);
const RUNNER_KINDS = new Set(["workspaceScript", "apiScript", "node", "exactLedgerShell"]);
const TASK01_GROUP = "enterprise_task01_entry";
const SEALED_GROUP = "task426_sealed_project_chain";
const SEALED_DRIVER = ".github/task12-install-295/contract-finance/run-sealed-project-chain-353-native.sh";
const TASK01_DRIVER = "services/api/prisma/run-enterprise-task01-local.cjs";
const TASK01_HELPER = "services/api/prisma/enterprise-task01-resources.cjs";
const TASK01_IMAGE = "sha256:ca0bd484cb98bf4b24eb1010e73fb3fcbd6714d240fbc1a10eea5b7dbecb641d";
const TASK01_FLAGS = ["--task01-packet", "--task01-inputs", "--task01-inputs-sha256", "--task01-artifacts", "--task01-confirm"];

function ciExecutionFor(group) {
  const category = group.ciExecution === undefined ? "automatic" : group.ciExecution;
  if (!["automatic", "manual-only"].includes(category) || (![TASK01_GROUP, SEALED_GROUP].includes(group.id) && category !== "automatic")) {
    fail("CI执行分类无效；旧组必须继续全部进入CI");
  }
  if (group.id === TASK01_GROUP && category !== "manual-only") fail("任务01必须显式登记manual-only");
  if (group.id === SEALED_GROUP && category !== "manual-only") fail("sealed 必须显式登记manual-only");
  return category;
}

function executionInventory(groups) {
  const result = { ciEligible: { groups: 0, files: 0, tests: 0 }, manualOnly: { groups: 0, files: 0, tests: 0 } };
  for (const group of groups) {
    const bucket = ciExecutionFor(group) === "automatic" ? result.ciEligible : result.manualOnly;
    bucket.groups += 1; bucket.files += group.testFiles?.length ?? 0; bucket.tests += group.pendingTests;
  }
  return result;
}

function fail(message) {
  throw new Error(message);
}

function assertInteger(value, label) {
  if (!Number.isInteger(value) || value < 0) {
    fail(`${label} 必须是非负整数`);
  }
}

function resolveRepositoryPath(relativePath, label) {
  if (typeof relativePath !== "string" || !relativePath || path.isAbsolute(relativePath)) {
    fail(`${label} 必须是仓库内相对路径`);
  }
  const resolved = path.resolve(root, relativePath);
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
    fail(`${label} 越出仓库边界`);
  }
  return resolved;
}

function loadJson(filePath) {
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function loadManifest(filePath = manifestPath) {
  return loadJson(filePath);
}

function discoverRunGatedPgSpecPaths(directory = apiSourceRoot) {
  const discovered = [];
  const visit = (currentDirectory) => {
    for (const entry of readdirSync(currentDirectory, { withFileTypes: true })) {
      const absolutePath = path.join(currentDirectory, entry.name);
      if (entry.isDirectory()) {
        visit(absolutePath);
        continue;
      }
      if (!entry.isFile() || !/\.spec\.ts$/u.test(entry.name)) continue;
      const source = readFileSync(absolutePath, "utf8");
      if (
        !/process\.env(?:\.RUN_[A-Z0-9_]+|\[\s*["']RUN_[A-Z0-9_]+["']\s*\])/u.test(
          source
        )
      ) {
        continue;
      }
      discovered.push(
        path.relative(root, absolutePath).split(path.sep).join("/")
      );
    }
  };
  visit(directory);
  return discovered.sort();
}

function assertRunGatedPgSpecsRegistered(registeredPaths) {
  const unregistered = discoverRunGatedPgSpecPaths().filter(
    (filePath) => !registeredPaths.has(filePath)
  );
  if (unregistered.length > 0) {
    fail(`RUN_* gated PG spec 未登记：${unregistered.join(", ")}`);
  }
}

function validateRunner(runner, groupId, rootPackage, apiPackage, migrationCount) {
  if (!runner || !RUNNER_KINDS.has(runner.kind)) {
    fail(`coveredGroups.${groupId}.runner.kind 不受支持`);
  }
  const exactGate = exactGates.get(migrationCount);
  if ((exactGate?.issue418Tests || migrationCount === 354 || migrationCount === 355 || migrationCount === 356 || migrationCount === 358 || migrationCount === 359 || migrationCount === 360 || migrationCount === 361 || migrationCount === 362 || migrationCount === 363 || migrationCount === 364 || migrationCount === 365 || migrationCount === 366 || migrationCount === 367 || migrationCount === 368 || migrationCount === 369 || migrationCount === 370 || migrationCount === 371 || migrationCount === 372 || migrationCount === 373 || migrationCount === 374 || migrationCount === 375 || migrationCount === 376) && groupId === "issue418_operating_dedup") {
    const [expected] = (migrationCount === 353 || migrationCount === 354 || migrationCount === 355 || migrationCount === 356 || migrationCount === 358 || migrationCount === 359 || migrationCount === 360 || migrationCount === 361 || migrationCount === 362 || migrationCount === 363 || migrationCount === 364 || migrationCount === 365 || migrationCount === 366 || migrationCount === 367 || migrationCount === 368 || migrationCount === 369 || migrationCount === 370 || migrationCount === 371 || migrationCount === 372 || migrationCount === 373 || migrationCount === 374 || migrationCount === 375 || migrationCount === 376 ? gate352.commandFor352(groupId) : exactGate.commandFor(groupId));
    if (runner.kind !== "exactLedgerShell" || runner.path !== expected ||
        Object.keys(runner).sort().join(",") !== "kind,path" ||
        !statSync(resolveRepositoryPath(expected, `${migrationCount} PostgreSQL 隔离入口`), { throwIfNoEntry: false })?.isFile()) {
      fail(`#418 只允许固定的 ${migrationCount} PostgreSQL 隔离入口`);
    }
    return;
  }
  if (groupId === SEALED_GROUP) {
    if (runner.kind !== "exactLedgerShell" || runner.path !== SEALED_DRIVER || runner.invocation !== "explicit_native_inputs" ||
        Object.keys(runner).sort().join(",") !== "invocation,kind,path" ||
        !statSync(resolveRepositoryPath(SEALED_DRIVER, "sealed 原生入口"), { throwIfNoEntry: false })?.isFile()) {
      fail("sealed 只允许固定的本机原生入口");
    }
    return;
  }
  if (groupId === "issue400_funded_correction") {
    const expected = ".github/task12-install-295/contract-finance/run-funded-353-ci.sh";
    if (runner.kind !== "exactLedgerShell" || runner.path !== expected ||
        Object.keys(runner).sort().join(",") !== "kind,path" ||
        !statSync(resolveRepositoryPath(expected, "353 funded PostgreSQL 入口"), { throwIfNoEntry: false })?.isFile()) {
      fail("funded 只允许固定的 353 PostgreSQL 隔离入口");
    }
    return;
  }
  if (groupId === gate334.historicalTakeoverGroup || runner.kind === "exactLedgerShell") {
    if (groupId !== gate334.historicalTakeoverGroup || runner.kind !== "exactLedgerShell" ||
        runner.path !== gate334.runner || Object.keys(runner).sort().join(",") !== "kind,path" ||
        !statSync(resolveRepositoryPath(runner.path, "334 PostgreSQL 隔离入口"), { throwIfNoEntry: false })?.isFile()) {
      fail("A28 只允许固定的 334 PostgreSQL 隔离入口");
    }
    return;
  }
  if (groupId === TASK01_GROUP || runner.invocation === "task01_explicit_inputs") {
    if (groupId !== TASK01_GROUP || runner.kind !== "node" || runner.path !== TASK01_DRIVER
      || runner.resourceHelper !== TASK01_HELPER || runner.imageId !== TASK01_IMAGE || runner.invocation !== "task01_explicit_inputs"
      || Object.keys(runner).sort().join(",") !== "imageId,invocation,kind,path,resourceHelper,resourceHelperSha256,sourceSha256") {
      fail("任务01只允许固定operator、资源helper与准确镜像");
    }
    // Bind the reviewed executable bodies, not postgres:16 strings in comments.
    // Parsing compiles syntax only: neither module is imported or executed here.
    for (const [relative, expected] of [[TASK01_DRIVER, runner.sourceSha256], [TASK01_HELPER, runner.resourceHelperSha256]]) {
      const source = readFileSync(resolveRepositoryPath(relative, "task01 source"));
      if (!/^[a-f0-9]{64}$/u.test(expected ?? "") || createHash("sha256").update(source).digest("hex") !== expected) {
        fail("任务01固定执行源码哈希不匹配");
      }
      new Script(source.toString("utf8"), { filename: relative });
    }
    return;
  }
  if (runner.kind === "workspaceScript") {
    if (!rootPackage.scripts?.[runner.script]) {
      fail(`coveredGroups.${groupId} 缺少根脚本 ${runner.script}`);
    }
  } else if (runner.kind === "apiScript") {
    if (!apiPackage.scripts?.[runner.script]) {
      fail(`coveredGroups.${groupId} 缺少 API 脚本 ${runner.script}`);
    }
  } else if (!runner.path) {
    fail(`coveredGroups.${groupId}.runner.path 不能为空`);
  }
  const runnerPath = resolveRepositoryPath(
    runner.path,
    `coveredGroups.${groupId}.runner.path`
  );
  if (!existsSync(runnerPath) || !statSync(runnerPath).isFile()) {
    fail(`coveredGroups.${groupId} runner 不存在：${runner.path}`);
  }
  const runnerSource = readFileSync(runnerPath, "utf8");
  if (
    !runnerSource.includes('"postgres:16"') ||
    !runnerSource.includes('"--pull=never"')
  ) {
    fail(`coveredGroups.${groupId} runner 未固定 postgres:16 与 --pull=never`);
  }
  if (
    runner.evidenceEnv !== undefined &&
    !/^[A-Z][A-Z0-9_]+$/u.test(runner.evidenceEnv)
  ) {
    fail(`coveredGroups.${groupId}.runner.evidenceEnv 非法`);
  }
}

function validateTestFile(file, label, seenPaths) {
  if (!file || !SUITE_STATUSES.has(file.suiteStatus)) {
    fail(`${label}.suiteStatus 非法`);
  }
  assertInteger(file.pendingTests, `${label}.pendingTests`);
  if (file.pendingTests === 0) fail(`${label}.pendingTests 不能为 0`);
  const absolutePath = resolveRepositoryPath(file.path, `${label}.path`);
  if (!existsSync(absolutePath) || !statSync(absolutePath).isFile()) {
    fail(`${label} 测试文件不存在：${file.path}`);
  }
  if (seenPaths.has(file.path)) fail(`测试文件重复登记：${file.path}`);
  seenPaths.add(file.path);
}

function validateManifest(manifest) {
  if (!manifest || manifest.schemaVersion !== 1) {
    fail("database dynamic gate manifest schemaVersion 必须为 1");
  }
  const { inventory, migrationBaseline, executionPolicy } = manifest;
  if (!inventory || !migrationBaseline || !executionPolicy) {
    fail("manifest 缺少 inventory、migrationBaseline 或 executionPolicy");
  }
  for (const key of [
    "pendingFiles",
    "fullyPendingSuites",
    "partiallyPendingSuites",
    "pendingTests",
    "coveredFiles",
    "coveredTests",
    "remainingFiles",
    "remainingTests"
  ]) {
    assertInteger(inventory[key], `inventory.${key}`);
  }
  if (executionPolicy.mode !== "local_disposable_only") {
    fail("executionPolicy.mode 必须为 local_disposable_only");
  }
  if (!executionPolicy.confirmation) {
    fail("executionPolicy.confirmation 不能为空");
  }
  if (
    migrationBaseline.postgresMajorVersion !== 16 ||
    migrationBaseline.containerImage !== "postgres:16" ||
    migrationBaseline.allowImagePull !== false
  ) {
    fail("manifest 必须固定为不拉取镜像的本机 PostgreSQL 16 动态门");
  }

  const sourceBaseline = deriveMigrationBaseline(migrationRoot);
  assertManifestBaseline(manifest, sourceBaseline);

  const rootPackage = loadJson(path.join(root, "package.json"));
  const apiPackage = loadJson(path.join(root, "services/api/package.json"));
  const seenGroupIds = new Set();
  const seenPaths = new Set();
  let coveredTests = 0;
  let coveredFiles = 0;
  let remainingTests = 0;
  let fullyPendingSuites = 0;
  let partiallyPendingSuites = 0;

  if (!Array.isArray(manifest.coveredGroups) || manifest.coveredGroups.length === 0) {
    fail("coveredGroups 不能为空");
  }
  for (const group of manifest.coveredGroups) {
    ciExecutionFor(group);
    if (!group.id || seenGroupIds.has(group.id)) {
      fail(`coveredGroups id 缺失或重复：${group.id ?? "missing"}`);
    }
    seenGroupIds.add(group.id);
    assertInteger(group.pendingTests, `coveredGroups.${group.id}.pendingTests`);
    if (!Array.isArray(group.testFiles) || group.testFiles.length === 0) {
      fail(`coveredGroups.${group.id}.testFiles 不能为空`);
    }
    let groupTests = 0;
    for (const file of group.testFiles) {
      validateTestFile(file, `coveredGroups.${group.id}`, seenPaths);
      groupTests += file.pendingTests;
      coveredFiles += 1;
      if (file.suiteStatus === "fully_pending") fullyPendingSuites += 1;
      else partiallyPendingSuites += 1;
    }
    if (groupTests !== group.pendingTests) {
      fail(`coveredGroups.${group.id} pendingTests 与文件小计不一致`);
    }
    if (group.id === POL113_POL115_GROUP) assertPol113Pol115Coverage(group);
    const issue418Tests = exactGates.get(migrationBaseline.expectedDirectoryCount)?.issue418Tests;
    if (issue418Tests && group.id === "issue418_operating_dedup") {
      const expected = issue418Tests();
      if (group.testFiles.length !== expected.length || expected.some(({ path, pendingTests, suiteStatus }) =>
        !group.testFiles.some(file => file.path === path && file.pendingTests === pendingTests && file.suiteStatus === suiteStatus))) {
        fail(`#418 的 ${migrationBaseline.expectedDirectoryCount} 测试清单与实际执行分片不一致`);
      }
    }
    validateRunner(group.runner, group.id, rootPackage, apiPackage, migrationBaseline.expectedDirectoryCount);
    coveredTests += group.pendingTests;
  }

  if (!Array.isArray(manifest.remainingFiles)) {
    fail("remainingFiles 必须为数组");
  }
  for (const [index, file] of manifest.remainingFiles.entries()) {
    const label = `remainingFiles.${index}`;
    validateTestFile(file, label, seenPaths);
    if (!/^RUN_[A-Z0-9_]+$/u.test(file.runFlag ?? "")) {
      fail(`${label}.runFlag 非法`);
    }
    if (
      !Array.isArray(file.databaseEnv) ||
      file.databaseEnv.length === 0 ||
      file.databaseEnv.some((key) => !/^[A-Z][A-Z0-9_]+$/u.test(key))
    ) {
      fail(`${label}.databaseEnv 非法`);
    }
    if (file.reason !== "missing_disposable_pg16_orchestration") {
      fail(`${label}.reason 必须明确为缺少一次性 PostgreSQL 16 编排`);
    }
    remainingTests += file.pendingTests;
    if (file.suiteStatus === "fully_pending") fullyPendingSuites += 1;
    else partiallyPendingSuites += 1;
  }

  assertRunGatedPgSpecsRegistered(seenPaths);

  const execution = executionInventory(manifest.coveredGroups);
  for (const category of ["ciEligible", "manualOnly"]) {
    for (const count of ["groups", "files", "tests"]) {
      if (manifest.executionInventory?.[category]?.[count] !== execution[category][count]) {
        fail(`CI执行分类库存漂移：${category}.${count}`);
      }
    }
  }

  const derived = {
    pendingFiles: seenPaths.size,
    fullyPendingSuites,
    partiallyPendingSuites,
    pendingTests: coveredTests + remainingTests,
    coveredFiles,
    coveredTests,
    remainingFiles: manifest.remainingFiles.length,
    remainingTests
  };
  for (const [key, value] of Object.entries(derived)) {
    if (inventory[key] !== value) {
      fail(`inventory.${key}=${inventory[key]}，派生值=${value}`);
    }
  }
  if (inventory.fullyPendingSuites + inventory.partiallyPendingSuites !== inventory.pendingFiles) {
    fail("pending suite 分类总数与 pendingFiles 不一致");
  }
  return {
    ...derived,
    migrationCount: sourceBaseline.expectedDirectoryCount,
    terminalMigration: sourceBaseline.terminalMigration,
    terminalMigrationChecksum: sourceBaseline.terminalMigrationChecksum
  };
}

function parseArguments(argv) {
  const options = {
    mode: "preview",
    candidateSha: undefined,
    confirmation: undefined,
    groups: []
  };
  const modes = new Set();
  const task01 = {};
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--list") {
      modes.add("list");
    } else if (argument === "--validate-manifest") {
      modes.add("validate");
    } else if (argument === "--execute") {
      modes.add("execute");
    } else if (argument === "--candidate-sha") {
      options.candidateSha = argv[++index];
      if (!options.candidateSha) fail("--candidate-sha 缺少值");
    } else if (argument === "--confirm") {
      options.confirmation = argv[++index];
      if (!options.confirmation) fail("--confirm 缺少值");
    } else if (argument === "--automatic-only") {
      if (options.automaticOnly) fail("--automatic-only 不能重复");
      options.automaticOnly = true;
    } else if (argument === "--group") {
      const group = argv[++index];
      if (!group) fail("--group 缺少数据库组名称");
      options.groups.push(group);
    } else if (argument === "--pol113-pol115-shard") {
      if (options.pol113Pol115Shard !== undefined) fail("--pol113-pol115-shard 不能重复");
      const shard = argv[++index];
      if (!shard) fail("--pol113-pol115-shard 缺少值");
      pol113Pol115Batches(shard);
      options.pol113Pol115Shard = shard;
    } else if (TASK01_FLAGS.includes(argument)) {
      if (Object.hasOwn(task01, argument)) fail(`任务01独立参数重复：${argument}`);
      task01[argument] = argv[++index];
      if (!task01[argument] || task01[argument].startsWith("--")) fail(`任务01独立参数缺少值：${argument}`);
    } else {
      fail(`未知参数：${argument}`);
    }
  }
  if (modes.size > 1) fail("--list、--validate-manifest 与 --execute 只能选择一个");
  options.mode = [...modes][0] ?? "preview";
  assertAutomaticSelection(options, Object.keys(task01).length > 0);
  assertPol113Pol115Selection(options);
  if (Object.keys(task01).length) {
    if (options.mode !== "execute" || !options.groups.includes(TASK01_GROUP)) {
      fail("任务01独立参数只能用于显式单独执行任务01组");
    }
    options.task01 = task01;
  }
  if (options.mode !== "execute" && (options.candidateSha || options.confirmation)) {
    fail("--candidate-sha 与 --confirm 只能和 --execute 一起使用");
  }
  return options;
}

function selectCoveredGroups(manifest, requestedGroups) {
  if (requestedGroups.length === 0) return manifest.coveredGroups;
  const uniqueGroups = new Set(requestedGroups);
  if (uniqueGroups.size !== requestedGroups.length) {
    fail("数据库组不能重复选择");
  }
  const knownGroups = new Set(manifest.coveredGroups.map((group) => group.id));
  const unknownGroups = requestedGroups.filter((group) => !knownGroups.has(group));
  if (unknownGroups.length > 0) {
    fail(`未知数据库组：${unknownGroups.join(", ")}`);
  }
  return manifest.coveredGroups.filter((group) => uniqueGroups.has(group.id));
}

function assertAutomaticSelection(options, hasTask01Inputs = Boolean(options.task01)) {
  if (options.automaticOnly && (options.groups.length > 0 || hasTask01Inputs)) {
    fail("--automatic-only 不能与 --group 或任务01独立参数同时使用");
  }
}

function groupsForInvocation(manifest, options) {
  assertPol113Pol115Selection(options);
  if (options.pol113Pol115Shard !== undefined) {
    const [group] = selectCoveredGroups(manifest, options.groups);
    return [projectPol113Pol115Shard(group, options.pol113Pol115Shard)];
  }
  if (!options.automaticOnly) return selectCoveredGroups(manifest, options.groups);
  assertAutomaticSelection(options);
  const automatic = manifest.coveredGroups.filter(group => ciExecutionFor(group) === "automatic");
  if (automatic.length === 0) fail("--automatic-only 未找到自动执行组");
  return automatic;
}

function assertPol113Pol115Selection(options) {
  if (options.pol113Pol115Shard !== undefined &&
    (options.automaticOnly || options.groups.length !== 1 || options.groups[0] !== POL113_POL115_GROUP)) {
    fail("--pol113-pol115-shard 仅用于单独选择 POL113-POL115 数据库组");
  }
}

function automaticScopeEvidence(manifest, options) {
  if (!options.automaticOnly) return {};
  const deferred = manifest.coveredGroups.filter(group => ciExecutionFor(group) === "manual-only");
  return {
    executionScope: "automatic-only",
    deferredManualOnly: {
      ...executionInventory(deferred).manualOnly,
      groupIds: deferred.map(group => group.id),
      executionStatus: "NOT_EXECUTED"
    }
  };
}

function selectedCoverage(groups) {
  return {
    pendingFiles: groups.reduce((total, group) => total + group.testFiles.length, 0),
    pendingTests: groups.reduce((total, group) => total + group.pendingTests, 0),
    coveredFiles: groups.reduce((total, group) => total + group.testFiles.length, 0),
    coveredTests: groups.reduce((total, group) => total + group.pendingTests, 0)
  };
}

function assertExecutionArguments(options, manifest) {
  if (!SHA_PATTERN.test(options.candidateSha ?? "")) {
    fail("--execute 必须提供完整 40 位 --candidate-sha");
  }
  if (options.confirmation !== manifest.executionPolicy.confirmation) {
    fail(
      `--execute 必须提供 --confirm ${manifest.executionPolicy.confirmation}`
    );
  }
  if (options.groups.length === 0 && manifest.remainingFiles?.length > 0) {
    fail("完整动态门存在未编排测试：" + manifest.remainingFiles.map(file => file.path).join(", "));
  }
  const selected = groupsForInvocation(manifest, options);
  if (selected.some(group => group.id === SEALED_GROUP) && options.groups.length > 0) {
    if (options.groups.length !== 1 || options.groups[0] !== SEALED_GROUP || selected.length !== 1) {
      fail("sealed 必须单独执行，不能与其他组混跑");
    }
    fail("sealed 请使用 run-sealed-project-chain-353-native.sh 原生入口并提供独立材料");
  }
  if (selected.some(group => group.id === TASK01_GROUP)) {
    if (options.groups.length !== 1 || options.groups[0] !== TASK01_GROUP || selected.length !== 1) {
      fail("任务01必须显式单独选择，不能默认all或与旧组混跑");
    }
    if (!options.task01 || TASK01_FLAGS.some(flag => !options.task01[flag])) fail("任务01必须提供全部独立输入和确认串");
    if (options.task01["--task01-confirm"] !== "LOCAL_TASK01_HTTP_PG") fail("任务01必须独立确认 LOCAL_TASK01_HTTP_PG");
    if (!/^[a-f0-9]{64}$/u.test(options.task01["--task01-inputs-sha256"])) fail("任务01输入清单SHA256必须为完整64位");
    for (const flag of ["--task01-packet", "--task01-inputs", "--task01-artifacts"]) {
      const value = options.task01[flag];
      if (!path.isAbsolute(value) || !value.startsWith("/private/tmp/") || path.normalize(value) !== value) fail("任务01独立路径必须是准确/private/tmp绝对路径");
    }
  }
}

function inheritedDatabaseTargetNames(env) {
  return Object.entries(env)
    .filter(([key, value]) => {
      const normalized = key.toUpperCase();
      return (
        Boolean(String(value ?? "").trim()) &&
        (normalized === "DATABASE_URL" || normalized.endsWith("_DATABASE_URL"))
      );
    })
    .map(([key]) => key)
    .sort();
}

function isLocalDockerSocketEndpoint(endpoint) {
  return (
    /^unix:\/\/\/[^\r\n]+$/u.test(endpoint) ||
    /^npipe:\/{4}\.\/pipe\/[^/\r\n]+$/u.test(endpoint)
  );
}

function normalizeDockerEndpoint(value) {
  const trimmed = String(value ?? "").trim();
  if (!trimmed) return "";
  try {
    const parsed = JSON.parse(trimmed);
    return typeof parsed === "string" ? parsed.trim() : trimmed;
  } catch {
    return trimmed.replace(/^"(.*)"$/u, "$1");
  }
}

function assertLocalDockerEndpoint(value, { allowEmpty = false } = {}) {
  const endpoint = normalizeDockerEndpoint(value);
  if (!endpoint && allowEmpty) return "";
  if (!isLocalDockerSocketEndpoint(endpoint)) {
    fail("数据库动态门拒绝远程或不可证明为本机 socket 的 Docker endpoint/context");
  }
  return endpoint;
}

function assertSafeExecutionEnvironment(env) {
  if (String(env.NODE_ENV ?? "").trim().toLowerCase() === "production") {
    fail("数据库动态门禁止在 NODE_ENV=production 下执行");
  }
  const targets = inheritedDatabaseTargetNames(env);
  if (targets.length > 0) {
    fail(`数据库动态门拒绝继承数据库目标变量：${targets.join(", ")}`);
  }
  assertLocalDockerEndpoint(env.DOCKER_HOST, { allowEmpty: true });
}

function createProbeEnvironment(sourceEnv, temporaryRoot) {
  const environment = {
    PATH: sourceEnv.PATH ?? "",
    HOME: sourceEnv.HOME ?? temporaryRoot,
    TMPDIR: temporaryRoot,
    NODE_ENV: "test"
  };
  for (const key of ["DOCKER_HOST", "DOCKER_CONTEXT"]) {
    if (sourceEnv[key]) environment[key] = sourceEnv[key];
  }
  return environment;
}

function createChildEnvironment(sourceEnv, temporaryRoot, dockerEndpoint) {
  const corepackHome = resolveCorepackHome(sourceEnv, temporaryRoot);
  const playwrightBrowsersPath = String(
    sourceEnv.PLAYWRIGHT_BROWSERS_PATH ?? ""
  ).trim();
  if (playwrightBrowsersPath && !path.isAbsolute(playwrightBrowsersPath)) {
    fail("PLAYWRIGHT_BROWSERS_PATH 必须是绝对路径");
  }
  const fontConfigFile = String(sourceEnv.FONTCONFIG_FILE ?? "").trim();
  if (fontConfigFile && !path.isAbsolute(fontConfigFile)) {
    fail("FONTCONFIG_FILE 必须是绝对路径");
  }
  const prismaEngineEnvironment = {};
  for (const key of [
    "PRISMA_QUERY_ENGINE_LIBRARY",
    "PRISMA_SCHEMA_ENGINE_BINARY"
  ]) {
    if (sourceEnv[key]) prismaEngineEnvironment[key] = sourceEnv[key];
  }
  return {
    PATH: sourceEnv.PATH ?? "",
    HOME: sourceEnv.HOME ?? temporaryRoot,
    TMPDIR: temporaryRoot,
    // Chromium uses the process locale to encode download filenames on Linux.
    LANG: "C.UTF-8",
    NODE_ENV: "test",
    CI: "true",
    DOCKER_HOST: dockerEndpoint,
    ...(sourceEnv.PNPM_BIN?.trim()
      ? { PNPM_BIN: sourceEnv.PNPM_BIN.trim() }
      : {}),
    ...(playwrightBrowsersPath
      ? { PLAYWRIGHT_BROWSERS_PATH: playwrightBrowsersPath }
      : {}),
    ...(fontConfigFile ? { FONTCONFIG_FILE: fontConfigFile } : {}),
    ...prismaEngineEnvironment,
    ...(corepackHome ? { COREPACK_HOME: corepackHome } : {})
  };
}

function runCommand(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const forwardOutput = options.forwardOutput === true;
    const child = spawn(command, args, {
      cwd: options.cwd ?? root,
      env: options.env,
      stdio: forwardOutput ? "inherit" : ["ignore", "pipe", "pipe"]
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      if (code === 0) return resolve({ stdout, stderr });
      const detail = forwardOutput
        ? ""
        : `：${`${stdout}\n${stderr}`.trim().slice(-2000)}`;
      reject(
        new Error(
          `${path.basename(command)} ${args.join(" ")} 失败` +
            `（code=${code ?? "none"}, signal=${signal ?? "none"}）${detail}`
        )
      );
    });
  });
}

async function assertRepositoryState(candidateSha, environment) {
  const topLevel = await runCommand("git", ["rev-parse", "--show-toplevel"], {
    env: environment
  });
  if (path.resolve(topLevel.stdout.trim()) !== root) {
    fail("当前命令不在预期仓库工作树内");
  }
  const head = await runCommand("git", ["rev-parse", "HEAD"], {
    env: environment
  });
  if (head.stdout.trim().toLowerCase() !== candidateSha.toLowerCase()) {
    fail(`候选 SHA 不一致：requested=${candidateSha} current=${head.stdout.trim()}`);
  }
  const status = await runCommand(
    "git",
    ["status", "--porcelain=v1", "--untracked-files=all"],
    { env: environment }
  );
  if (status.stdout.trim()) {
    fail("数据库动态门要求干净工作树；当前存在未提交或未跟踪文件");
  }
  return head.stdout.trim();
}

async function resolveLocalDocker(environment, image) {
  const context = await runCommand(
    docker,
    ["context", "inspect", "--format", "{{json .Endpoints.docker.Host}}"],
    { env: environment }
  );
  const endpoint = assertLocalDockerEndpoint(context.stdout);
  const pinnedEnvironment = { ...environment, DOCKER_HOST: endpoint };
  delete pinnedEnvironment.DOCKER_CONTEXT;
  await runCommand(docker, ["info", "--format", "{{json .ServerVersion}}"], {
    env: pinnedEnvironment
  });
  const imageResult = await runCommand(
    docker,
    ["image", "inspect", "--format", "{{.Id}}", image],
    { env: pinnedEnvironment }
  );
  const imageId = imageResult.stdout.trim();
  if (!imageId) fail(`本机缺少已缓存镜像 ${image}；动态门禁止自动拉取`);
  return { endpoint, imageId };
}

const current330Lanes = Object.freeze({
  line_a_real_db: "line-a",
  task398_shared_standard: "task398-standard"
});

function assertAutomaticBaselineAdmitted(migrationCount) {
  if (migrationCount > 334 && !exactGates.has(migrationCount)) fail(`${migrationCount} PostgreSQL 动态基线未准入`);
}

function resolveGroupCommand(group, options = {}) {
  if (group.id !== TASK01_GROUP) assertAutomaticBaselineAdmitted(options.migrationCount);
  const { migrationCount } = options;
  const exactGate = exactGates.get(migrationCount);
  if (exactGate && (migrationCount === 334 || group.id !== TASK01_GROUP)) {
    const dispatch = exactGate.commandFor(group.id, options.candidateSha, group.pol113Pol115Shard);
    if (!dispatch) fail(`${migrationCount} PostgreSQL 动态组未接入：${group.id}`);
    if (!/^[a-f0-9]{40}$/u.test(options.candidateSha ?? "")) fail(`${migrationCount} 运行必须提供完整候选 SHA`);
    const [runner, ...args] = dispatch;
    return { command: "bash", args: [resolveRepositoryPath(runner, `${migrationCount} PostgreSQL 隔离入口`), ...args] };
  }
  if (group.id === gate334.historicalTakeoverGroup) fail("A28 需要准确的 334 迁移基线");
  if (options.migrationCount === 330 && Object.hasOwn(current330Lanes, group.id)) {
    if (!/^[a-f0-9]{40}$/u.test(options.candidateSha ?? "")) fail("330 运行必须提供完整候选 SHA");
    return {
      command: "bash",
      args: [
        resolveRepositoryPath(".github/task12-install-295/contract-finance/run-contract-adjacent-ci.sh", "330 PostgreSQL 隔离入口"),
        options.candidateSha,
        current330Lanes[group.id],
        "--text-direct-330"
      ]
    };
  }
  if (group.id === TASK01_GROUP) {
    if (!options.task01 || TASK01_FLAGS.some(flag => !options.task01[flag])) fail("任务01必须提供全部独立输入和确认串");
    return { command: process.execPath, args: [resolveRepositoryPath(TASK01_DRIVER, "task01 driver"),
      "--packet", options.task01["--task01-packet"], "--inputs", options.task01["--task01-inputs"],
      "--inputs-sha256", options.task01["--task01-inputs-sha256"], "--artifacts", options.task01["--task01-artifacts"]] };
  }
  const task398Modes = { task398_shared_standard: [], task398_browser: ["--browser-real"], task398_browser_completion: ["--browser-completion-real"], task407_public_cash_handover: ["--cash-handover-real"], task409_principal_return: ["--principal-return-real"], task410_company_proxy_repayment: ["--company-proxy-repayment-real"] };
  if (Object.hasOwn(task398Modes, group.id)) {
    const runnerPath = "services/api/prisma/run-task398-shared-standard-local.cjs";
    if (group.runner.kind !== "node" || group.runner.path !== runnerPath) fail("任务398运行入口不匹配");
    return { command: process.execPath, args: [resolveRepositoryPath(runnerPath, "任务398运行入口"), ...task398Modes[group.id]] };
  }
  // This dispatcher runs only after the gate's real generate + build preflight.
  // Standalone pnpm entry points retain their normal preparation lifecycle.
  const pol108Shards = {
    operating_projection_pol108: "core",
    operating_projection_pol108_facts: "facts",
    operating_projection_pol108_impacts: "impacts"
  };
  if (Object.hasOwn(pol108Shards, group.id)) {
    return { command: process.execPath, args: [
      resolveRepositoryPath(group.runner.path, `${group.id}.runner.path`),
      "--shard", pol108Shards[group.id]
    ] };
  }
  if (group.id === POL113_POL115_GROUP && group.pol113Pol115Shard !== undefined) {
    return { command: process.execPath, args: [
      resolveRepositoryPath(group.runner.path, `${group.id}.runner.path`),
      "--shard", group.pol113Pol115Shard
    ] };
  }
  if (group.runner.kind === "workspaceScript") {
    return { command: pnpm, args: [group.runner.script] };
  }
  if (group.runner.kind === "apiScript") {
    return {
      command: pnpm,
      args: ["--filter", "@jiangkong/api", group.runner.script]
    };
  }
  return {
    command: process.execPath,
    args: [resolveRepositoryPath(group.runner.path, `${group.id}.runner.path`)]
  };
}

async function runPreflight(environment) {
  const started = performance.now();
  await runCommand(
    pnpm,
    ["--filter", "@jiangkong/api", "exec", "prisma", "generate"],
    { env: environment, forwardOutput: true }
  );
  await runCommand(pnpm, ["--filter", "@jiangkong/api", "build"], {
    env: { ...environment, NODE_OPTIONS: "--max-old-space-size=4096" },
    forwardOutput: true
  });
  process.stdout.write(`[database-dynamic-timing] ${JSON.stringify({ phase: "prepare.generate-and-build", durationMs: Math.round(performance.now() - started) })}\n`);
}

function postgres289Preflight(manifest, groups) {
  if (manifest.migrationBaseline.expectedDirectoryCount !== 289 ||
      manifest.migrationBaseline.terminalMigration !== "20261119000500_contract_outside_archive_evidence_voucher_check" ||
      manifest.migrationBaseline.terminalMigrationChecksum !== "90c194e51d72760db01145dca0678fdf4ff427c017074d1728c76e6dc876c0e4") return undefined;
  return groups.map(group => ({
    id: group.id,
    ...(group.pol113Pol115Shard ? { shard: group.pol113Pol115Shard } : {}),
    runner: group.runner.path,
    originalTestFiles: group.testFiles.map(file => file.path),
    execution: "blocked",
    reason: group.id === TASK01_GROUP ? "manual_only_289_not_qualified" :
      group.id === "contract_settlement_v2" ? "use_sealed_289_settlement_runner" :
      group.id === "contract_template_scenario" ? "use_sealed_289_template_runner" :
      group.id === "settlement_draft_lifecycle" ? "use_sealed_289_draft_runner" :
      group.id === "fund_execution_v7" ? "use_sealed_289_v7_runner" :
      group.id === "invoice_ledger_pol260" ? "use_sealed_289_invoice_runner" :
      group.id === "necessary_expense_reserve_pol279" ? "use_sealed_289_pol279_runner" :
      group.id === "project_fund_dispute_pol280" ? "use_sealed_289_pol280_runner" :
      group.id === "operating_projection_pol108" ? "use_sealed_289_pol108_core_runner" :
      group.id === "operating_projection_pol108_facts" ? "use_sealed_289_pol108_facts_runner" :
      group.id === "operating_projection_pol108_impacts" ? "use_sealed_289_pol108_impacts_runner" : group.id === "project_close_profit_pol109" ? "use_sealed_289_pol109_runner" : group.id === "clearing_reconciliation_pol275" ? "use_sealed_289_pol275_runner" : group.id === "project_financing_quota" ? "use_sealed_289_pfq_runner" :
      group.id === "employee_onboarding" ? "onboarding_static_material_staged_not_admitted" : "same_instance_289_handoff_missing"
  }));
}

async function executeGate({ manifest, options, sourceEnv = process.env }) {
  assertExecutionArguments(options, manifest);
  assertSafeExecutionEnvironment(sourceEnv);
  const coveredGroups = groupsForInvocation(manifest, options);
  const mapping = postgres289Preflight(manifest, coveredGroups);
  if (mapping) fail(`289 runner preflight rejected: ${JSON.stringify(mapping.map(({id, shard, reason}) => ({id, shard, reason})))}`);
  const coverage = selectedCoverage(coveredGroups);
  if (coveredGroups.length === 1 && coveredGroups[0].id === TASK01_GROUP) {
    if (sourceEnv.GITHUB_ACTIONS === "true") fail("任务01仅限本机独立授权，禁止GitHub Actions自动执行");
    // The operator owns its exact source/dependency/build/TLS/ACL admissions.
    // No generic build, Docker discovery, temporary resource or SQL precedes it.
    const environment = { PATH: sourceEnv.PATH ?? "", LANG: "C", LC_ALL: "C", NODE_ENV: "test",
      JG_TASK01_EXECUTION_APPROVED: "LOCAL_TASK01_HTTP_PG", JG_TASK01_EXPECTED_SOURCE_SHA: options.candidateSha.toLowerCase() };
    const resolved = resolveGroupCommand(coveredGroups[0], options);
    await runCommand(resolved.command, resolved.args, { env: environment, forwardOutput: true });
    return { status: "task01-operator-completed", scope: "first-case-tracer-only", candidateSha: options.candidateSha,
      driverReceiptPath: path.join(options.task01["--task01-artifacts"], "task01-receipt.json"),
      coveredTests: 1, fullDynamicGate: false, executionInventory: executionInventory(coveredGroups), ciExecution: "manual-only" };
  }
  const migrationCount = manifest.migrationBaseline.expectedDirectoryCount;
  assertAutomaticBaselineAdmitted(migrationCount);
  const exactGate = exactGates.get(migrationCount);
  if (exactGate?.matchesBaseline && !exactGate.matchesBaseline(manifest.migrationBaseline)) {
    fail(`${migrationCount} PostgreSQL 动态基线摘要未准入`);
  }
  if (exactGate) {
    const unadmitted = exactGate.unadmittedGroups(coveredGroups);
    if (unadmitted.length) fail(`${migrationCount} PostgreSQL 动态组未接入：${unadmitted.join(", ")}`);
  }
  const temporaryRoot = await mkdtemp(
    path.join(tmpdir(), "jiangkong-database-dynamic-gate-" +
      (options.pol113Pol115Shard === undefined ? "" : options.pol113Pol115Shard + "-"))
  );
  const startedAt = new Date();
  const groupReceipts = [];
  let completed = false;
  try {
    const probeEnvironment = createProbeEnvironment(sourceEnv, temporaryRoot);
    const candidateSha = await assertRepositoryState(
      options.candidateSha,
      probeEnvironment
    );
    const dockerReceipt = await resolveLocalDocker(
      probeEnvironment,
      manifest.migrationBaseline.containerImage
    );
    const childEnvironment = createChildEnvironment(
      sourceEnv,
      temporaryRoot,
      dockerReceipt.endpoint
    );
    childEnvironment.LOCAL_PG16_DYNAMIC_GATE =
      manifest.executionPolicy.confirmation;
    childEnvironment.DATABASE_DYNAMIC_GATE_CANDIDATE_SHA = candidateSha;
    // The remaining runner owns preparation for both standalone and CI use.
    // No environment flag or persisted cache can bypass that preparation.
    if (!exactGate && coveredGroups.some(group => group.id !== "remaining_dynamic_postgresql16" &&
        !(migrationCount === 330 && Object.hasOwn(current330Lanes, group.id)))) {
      await runPreflight(childEnvironment);
    }

    for (const group of coveredGroups) {
      await assertRepositoryState(candidateSha, probeEnvironment);
      const groupStartedAt = Date.now();
      const resolved = resolveGroupCommand(group, { candidateSha, migrationCount });
      const groupEnvironment = { ...childEnvironment };
      if (["task398_shared_standard", "task398_browser", "task398_browser_completion", "task407_public_cash_handover", "task409_principal_return", "task410_company_proxy_repayment"].includes(group.id)) groupEnvironment.TASK398_EXPECTED_SHA = candidateSha;
      if (group.id === POL113_POL115_GROUP) {
        // The preflight above generated this checkout's client and built the API.
        groupEnvironment.POL113_POL115_PREPARED_SHA = candidateSha;
      }
      if (group.runner.evidenceEnv) {
        groupEnvironment[group.runner.evidenceEnv] = path.join(
          temporaryRoot,
          `${group.id}-evidence.json`
        );
      }
      process.stdout.write(
        `[database-dynamic-gate] start ${group.id}${group.pol113Pol115Shard ? "/" + group.pol113Pol115Shard : ""} (${group.pendingTests} pending tests)\n`
      );
      await runCommand(resolved.command, resolved.args, {
        env: groupEnvironment,
        forwardOutput: true
      });
      groupReceipts.push({
        id: group.id,
        ...(group.pol113Pol115Shard ? { shard: group.pol113Pol115Shard } : {}),
        pendingTests: group.pendingTests,
        durationMs: Date.now() - groupStartedAt,
        status: "passed"
      });
    }
    await assertRepositoryState(candidateSha, probeEnvironment);

    const finishedAt = new Date();
    const receipt = {
      schemaVersion: 1,
      gate: manifest.id,
      mode: "local_disposable_postgresql16",
      status: "passed",
      candidateSha,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      migrationCount: manifest.migrationBaseline.expectedDirectoryCount,
      terminalMigration: manifest.migrationBaseline.terminalMigration,
      terminalMigrationChecksum: manifest.migrationBaseline.terminalMigrationChecksum,
      ...(exactGate?.matchesBaseline ? {
        preflightContainerImage: manifest.migrationBaseline.containerImage,
        preflightContainerImageId: dockerReceipt.imageId
      } : {
        containerImage: manifest.migrationBaseline.containerImage,
        containerImageId: dockerReceipt.imageId
      }),
      coveredTests: coverage.coveredTests,
      coveredFiles: coverage.coveredFiles,
      executionInventory: executionInventory(coveredGroups),
      ...automaticScopeEvidence(manifest, options),
      remainingTests: manifest.inventory.remainingTests,
      remainingFiles: manifest.inventory.remainingFiles,
      groups: groupReceipts
    };
    process.stdout.write(`${JSON.stringify(receipt)}\n`);
    completed = true;
    return receipt;
  } finally {
    if (completed) {
      await rm(temporaryRoot, { recursive: true, force: true });
    } else {
      // mkdtemp creates a private 0700 root. Keep failure traces inside it;
      // group runners still clean their own containers, and no passed receipt is emitted.
      process.stderr.write(`[database-dynamic-gate] failure artifacts retained: ${temporaryRoot}\n`);
    }
  }
}

function preview(manifest, validation, options) {
  const coveredGroups = groupsForInvocation(manifest, options);
  const coverage = selectedCoverage(coveredGroups);
  const payload = {
    schemaVersion: 1,
    gate: manifest.id,
    mode: options.mode,
    ...(options.pol113Pol115Shard ? { shard: options.pol113Pol115Shard } : {}),
    executed: false,
    executionInventory: executionInventory(coveredGroups),
    ...automaticScopeEvidence(manifest, options),
    manifestValid: true,
    migrationCount: validation.migrationCount,
    terminalMigration: validation.terminalMigration,
    terminalMigrationChecksum: validation.terminalMigrationChecksum,
    pendingFiles: coverage.pendingFiles,
    pendingTests: coverage.pendingTests,
    coveredFiles: coverage.coveredFiles,
    coveredTests: coverage.coveredTests,
    remainingFiles: validation.remainingFiles,
    remainingTests: validation.remainingTests
  };
  if (options.mode === "list") {
    const mapping = postgres289Preflight(manifest, coveredGroups);
    if (mapping) payload.postgres289Preflight = mapping;
  }
  if (options.mode === "list") {
    payload.coveredGroups = coveredGroups.map((group) => ({
      id: group.id,
      ciExecution: ciExecutionFor(group),
      pendingTests: group.pendingTests,
      testFiles: group.testFiles.map((file) => file.path),
      runner: group.runner
    }));
    payload.remaining = manifest.remainingFiles.map((file) => ({
      path: file.path,
      pendingTests: file.pendingTests,
      runFlag: file.runFlag,
      databaseEnv: file.databaseEnv,
      reason: file.reason
    }));
  }
  process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  if (options.mode === "preview") {
    process.stdout.write(
      "仅完成只读预览，未调用 git、Docker、PostgreSQL 或测试 runner。\n" +
        "执行前请先使用 --validate-manifest 或 --list；动态执行还必须显式提供候选 SHA 与确认串。\n"
    );
  }
  return payload;
}

async function main(argv = process.argv.slice(2)) {
  const options = parseArguments(argv);
  const manifest = loadManifest();
  const validation = validateManifest(manifest);
  if (options.mode === "execute") {
    return executeGate({ manifest, options });
  }
  return preview(manifest, validation, options);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(
      `数据库动态门失败：${error instanceof Error ? error.message : String(error)}\n`
    );
    process.exitCode = 1;
  });
}

module.exports = {
  assertExecutionArguments,
  assertLocalDockerEndpoint,
  assertRepositoryState,
  assertRunGatedPgSpecsRegistered,
  assertSafeExecutionEnvironment,
  createChildEnvironment,
  createProbeEnvironment,
  discoverRunGatedPgSpecPaths,
  executeGate,
  inheritedDatabaseTargetNames,
  isLocalDockerSocketEndpoint,
  loadManifest,
  main,
  normalizeDockerEndpoint,
  parseArguments,
  resolveGroupCommand,
  root,
  selectCoveredGroups,
  validateManifest
};
