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

test("main CI workflow defines 5 streamlined jobs and preserves all core safety gates", async () => {
  const workflow = await readFile(join(root, ".github/workflows/ci.yml"), "utf8");
  assert.match(workflow, /permissions:\n  contents: read/u);
  assert.match(workflow, /cancel-in-progress: true/u);
  assert.doesNotMatch(workflow, /task12-install-/u);

  const quality = jobBlock(workflow, "quality-gates");
  assert.match(quality, /pnpm check:migration-baseline/u);
  assert.match(quality, /pnpm test:ci-orchestration/u);
  assert.match(quality, /pnpm audit --prod --audit-level high/u);
  assert.match(quality, /pnpm typecheck/u);
  assert.match(quality, /pnpm lint/u);
  assert.match(quality, /go-live-safety-self-test\.sh/u);

  const unit = jobBlock(workflow, "unit-test-gates");
  assert.match(unit, /target: \[api-1, api-2, api-3, api-4, web, shared-domain\]/u);
  assert.match(unit, /--shard="\$shard\/4"/u);

  const build = jobBlock(workflow, "build-and-smoke");
  assert.match(build, /pnpm --filter @jiangkong\/api build/u);
  assert.match(build, /pnpm --filter @jiangkong\/web-admin build/u);
  assert.match(build, /pnpm --filter @jiangkong\/web-admin check:ui/u);
  assert.match(build, /pnpm inspect:release-manifests/u);
  assert.match(build, /test:e2e:p0/u);

  const pgCore = jobBlock(workflow, "postgresql16-core-gate");
  assert.match(pgCore, /fail-fast: false/u);
  assert.match(
    pgCore,
    /group: \[contract_template_scenario, payment_execution, issue420_approval_center\]/u
  );
  assert.match(pgCore, /PG16_GATE_GROUP: \$\{\{ matrix\.group \}\}/u);
  assert.match(pgCore, /--group "\$PG16_GATE_GROUP"/u);
  assert.doesNotMatch(pgCore, /for group in/u);

  const release = jobBlock(workflow, "release-gates");
  assert.match(release, /needs: \[quality-gates, unit-test-gates, build-and-smoke, postgresql16-core-gate\]/u);
  assert.match(release, /test "\$QUALITY_RESULT" = success/u);
  assert.match(release, /test "\$TEST_RESULT" = success/u);
  assert.match(release, /test "\$BUILD_RESULT" = success/u);
  assert.match(release, /test "\$DYNAMIC_RESULT" = success/u);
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
