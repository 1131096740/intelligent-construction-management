import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const localGate = join(root, "scripts", "ops", "run-local-release-gate.sh");

function jobBlock(workflow, jobName) {
  const marker = `  ${jobName}:`;
  const start = workflow.indexOf(marker);
  assert.notEqual(start, -1, `missing workflow job ${jobName}`);
  const remainder = workflow.slice(start + marker.length);
  const nextJob = /^  [a-z0-9_-]+:\s*$/mu.exec(remainder);
  const end = nextJob ? start + marker.length + nextJob.index : workflow.length;
  return workflow.slice(start, end);
}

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

test("main CI workflow defines change-aware fast gates and preserves all core safety gates", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /permissions:\n  contents: read/u);
  assert.match(workflow, /cancel-in-progress: true/u);
  assert.doesNotMatch(workflow, /task12-install-/u);

  const changes = jobBlock(workflow, "changes");
  for (const flag of ["web", "api", "shared", "prisma", "ci", "unit_targets", "has_unit_targets"]) {
    assert.match(changes, new RegExp(`${flag}: \\$\\{\\{ steps\\.detect\\.outputs\\.${flag} \\}\\}`, "u"));
  }
  assert.match(changes, /git diff --name-only "origin\/\$\{base_branch\}\.\.\.HEAD"/u);
  assert.match(changes, /unit_targets=\["api-1","api-2","api-3","api-4","web","shared-domain"\]/u);

  const quality = jobBlock(workflow, "quality-gates");
  assert.match(quality, /needs: \[changes\]/u);
  assert.match(quality, /actions\/cache@/u);
  assert.match(quality, /\.tsbuildinfo/u);
  assert.match(quality, /pnpm check:migration-baseline/u);
  assert.match(quality, /pnpm test:ci-orchestration/u);
  assert.match(quality, /pnpm audit --prod --audit-level high/u);
  assert.match(quality, /pnpm check:architecture-boundaries/u);
  assert.match(quality, /check-business-errors/u);
  assert.match(quality, /go-live-safety-self-test\.sh/u);
  assert.match(quality, /vue-tsc --noEmit --incremental/u);
  assert.match(quality, /tsc --noEmit --incremental/u);
  assert.match(quality, /pnpm --filter @jiangkong\/web-admin lint/u);
  assert.match(quality, /pnpm --filter @jiangkong\/api lint/u);

  const unit = jobBlock(workflow, "unit-test-gates");
  assert.match(unit, /needs: \[changes\]/u);
  assert.match(unit, /if: needs\.changes\.outputs\.has_unit_targets == 'true'/u);
  assert.match(unit, /target: \$\{\{ fromJson\(needs\.changes\.outputs\.unit_targets\) \}\}/u);
  assert.match(unit, /--config jest\.runtime\.config\.cjs --maxWorkers=100% --changedSince="origin\/\$\{base_branch\}" --passWithNoTests/u);
  assert.match(unit, /--config jest\.runtime\.config\.cjs --maxWorkers=100% --shard="\$shard\/4"/u);
  assert.doesNotMatch(unit, /--runInBand/u);
  assert.match(unit, /vitest run --changed="origin\/\$\{base_branch\}" --passWithNoTests/u);

  const build = jobBlock(workflow, "build-and-smoke");
  assert.match(build, /needs: \[changes\]/u);
  assert.match(build, /actions\/cache@/u);
  assert.match(build, /pnpm --filter @jiangkong\/api build/u);
  assert.match(build, /pnpm --filter @jiangkong\/web-admin build/u);
  assert.match(build, /pnpm --filter @jiangkong\/web-admin check:ui/u);
  assert.match(build, /if: github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.prisma == 'true'/u);
  assert.match(build, /pnpm inspect:release-manifests/u);
  assert.match(
    build,
    /name: Verify P0 browser smoke\n\s+if: github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.web == 'true' \|\| needs\.changes\.outputs\.shared == 'true' \|\| needs\.changes\.outputs\.ci == 'true'\n\s+run: pnpm --filter @jiangkong\/web-admin test:e2e:p0/u
  );

  const pgCore = jobBlock(workflow, "postgresql16-core-gate");
  assert.match(pgCore, /needs: \[changes\]/u);
  assert.match(pgCore, /if: github\.event_name != 'pull_request' \|\| needs\.changes\.outputs\.prisma == 'true'/u);
  assert.match(pgCore, /fail-fast: false/u);
  assert.match(
    pgCore,
    /group: \[contract_simple_takeover, issue420_approval_center, issue421_signed_settlement_ledger\]/u
  );
  assert.match(pgCore, /PG16_GATE_GROUP: \$\{\{ matrix\.group \}\}/u);
  assert.match(pgCore, /run-contract-simple-takeover-local\.cjs/u);
  assert.match(pgCore, /run-issue420-approval-center-local\.cjs/u);
  assert.match(pgCore, /run-issue421-ledger-local\.cjs/u);
  assert.doesNotMatch(pgCore, /for group in/u);

  const release = jobBlock(workflow, "release-gates");
  assert.match(
    release,
    /needs: \[changes, quality-gates, unit-test-gates, build-and-smoke, postgresql16-core-gate\]/u
  );
  assert.match(release, /test "\$CHANGES_RESULT" = success/u);
  assert.match(release, /test "\$QUALITY_RESULT" = success/u);
  assert.match(release, /test "\$TEST_RESULT" = success -o "\$TEST_RESULT" = skipped/u);
  assert.match(release, /test "\$BUILD_RESULT" = success -o "\$BUILD_RESULT" = skipped/u);
  assert.match(release, /test "\$DYNAMIC_RESULT" = success -o "\$DYNAMIC_RESULT" = skipped/u);

  const runtimeJest = await readFile(join(root, "services/api/jest.runtime.config.cjs"), "utf8");
  const swcTransformer = await readFile(join(root, "services/api/jest.swc-transformer.cjs"), "utf8");
  assert.match(runtimeJest, /jest\.swc-transformer\.cjs/u);
  assert.match(swcTransformer, /@swc\/jest/u);
});

test("manual full-matrix CI workflow is workflow_dispatch-only", async () => {
  const fullMatrix = await readFile(join(root, ".github/workflows/ci-full-matrix.yml"), "utf8");
  assert.match(fullMatrix, /on:\n  workflow_dispatch:/u);
  assert.doesNotMatch(fullMatrix, /^\s*pull_request:/mu);
});

test("deploy-production workflow remains manual-only and intact", async () => {
  const deploy = await readFile(join(root, ".github/workflows/deploy-production.yml"), "utf8");
  assert.match(deploy, /on:\n  workflow_dispatch:/u);
  assert.match(deploy, /DEPLOY JGZG PRODUCTION/u);
});
